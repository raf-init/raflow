(() => {
  const R = window.Raflow,
    { $, $$, esc } = R;

  R.openExpressionEditor = (node) => {
    const panel = $("#expressionPanel");
    const host = $("#expressionAssignments");

    if (!panel || !host) return;

    panel.dataset.nodeId = node.id;
    host.innerHTML = "";

    (node.expressions || []).forEach((expression) => {
      R.addExpressionRow(expression);
    });

    panel.classList.remove("hidden");
  };

  function getResponseSources(responseNodeId) {
    const groups = [
      { label: "Input Schema", items: [] },
      { label: "Workflow Variables", items: [] },
      { label: "Workflow Constants", items: [] },
      { label: "Upstream Decision Outputs", items: [] },
      { label: "Upstream Expression Outputs", items: [] },
      { label: "Upstream Merge Outputs", items: [] },
    ];

    const usedPaths = new Set();

    const addSource = (groupIndex, path, label, type = "") => {
      if (!path || usedPaths.has(path)) return;

      usedPaths.add(path);

      groups[groupIndex].items.push({
        path,
        label: label || path,
        type,
      });
    };

    // Input Schema
    (R.getSchemaFields?.("input") || []).forEach((field) => {
      addSource(0, field.path, field.path, field.type);
    });

    // Workflow Variables
    (R.getWorkflowVariables?.() || []).forEach((variable) => {
      addSource(
        1,
        variable.name,
        variable.name,
        variable.dataType || variable.DataType || "",
      );
    });

    // Workflow Constants
    (R.getWorkflowConstants?.() || []).forEach((constant) => {
      addSource(
        2,
        constant.name,
        constant.name,
        constant.dataType || constant.DataType || "",
      );
    });

    // Find all nodes connected upstream of this Response node.
    const incoming = new Map();

    (R.graph.connections || []).forEach((connection) => {
      if (!incoming.has(connection.to)) {
        incoming.set(connection.to, []);
      }

      incoming.get(connection.to).push(connection.from);
    });

    const visited = new Set();

    const visitPrevious = (nodeId) => {
      for (const previousId of incoming.get(nodeId) || []) {
        if (visited.has(previousId)) continue;

        visited.add(previousId);
        visitPrevious(previousId);
      }
    };

    visitPrevious(responseNodeId);

    // Collect outputs from upstream Decision and Expression nodes.
    for (const previousNode of R.graph.nodes) {
      if (!visited.has(previousNode.id)) continue;

      if (previousNode.type === "decision") {
        const table = R.tables?.get(previousNode.tableId || previousNode.id);

        (table?.outputs || []).forEach((output) =>
          addSource(
            3,
            output.source,
            `${output.label || output.source} — ${output.source}`,
          ),
        );
      }

      if (previousNode.type === "expression") {
        (previousNode.expressions || []).forEach((expression) => {
          addSource(4, expression.output, expression.output, "Number");
        });
      }

      if (previousNode.type === "merge") {
        (previousNode.mergeMappings || []).forEach((mapping) => {
          if (mapping.destination) {
            addSource(
              5,
              mapping.destination,
              `${mapping.destination} — Merge output`,
            );
          }
        });
      }
    }

    return groups.filter((group) => group.items.length > 0);
  }

  R.openResponseEditor = (node) => {
    const panel = $("#responsePanel");
    const host = $("#responseMappings");

    if (!panel || !host) return;

    panel.dataset.nodeId = node.id;
    host.innerHTML = "";

    const outputSchema = R.getSchema?.("output");
    const fields = outputSchema?.fields || [];

    const getSchemaFields = (items, parentPath = "") => {
      const result = [];

      for (const field of items) {
        const path = parentPath ? `${parentPath}.${field.name}` : field.name;

        if (field.type === "Object") {
          result.push(...getSchemaFields(field.properties || [], path));
        } else {
          result.push({
            path,
            type: field.type,
            required: field.required,
          });
        }
      }

      return result;
    };

    const schemaFields = getSchemaFields(fields);

    const existingMappings = new Map(
      (node.responseMappings || []).map((mapping) => [
        mapping.output,
        mapping.source,
      ]),
    );

    const availableGroups = getResponseSources(node.id);

    schemaFields.forEach((field) => {
      R.addResponseMappingRow({
        output: field.path,
        source: existingMappings.get(field.path) || "",
        type: field.type,
        required: field.required,
        availableGroups,
      });
    });

    panel.classList.remove("hidden");
  };

  R.addResponseMappingRow = (mapping = {}) => {
    const host = $("#responseMappings");

    const row = document.createElement("div");
    row.className = "response-mapping-row";

    row.dataset.required = mapping.required ? "true" : "false";

    const groups = mapping.availableGroups || [];

    const sourceExists = groups.some((group) =>
      group.items.some((item) => item.path === mapping.source),
    );

    const optionsHtml = `
    <option value="">Select a source...</option>

    ${
      mapping.source && !sourceExists
        ? `<option value="${esc(mapping.source)}" selected>
             Previously saved: ${esc(mapping.source)}
           </option>`
        : ""
    }

    ${groups
      .map(
        (group) => `
          <optgroup label="${esc(group.label)}">
            ${group.items
              .map(
                (item) => `
                  <option value="${esc(item.path)}"
                    ${item.path === mapping.source ? "selected" : ""}>
                    ${esc(item.label)}
                    ${item.type ? `(${esc(item.type)})` : ""}
                  </option>
                `,
              )
              .join("")}
          </optgroup>
        `,
      )
      .join("")}
  `;

    row.innerHTML = `
    <label>
      Output
      <input type="text"
             class="response-output"
             value="${esc(mapping.output || "")}"
             readonly>
    </label>

    <label>
      Source
      <select class="response-source">
        ${optionsHtml}
      </select>
    </label>

    <div class="response-mapping-info">
      <span>${esc(mapping.type || "String")}</span>
      ${
        mapping.required
          ? '<span class="required-label">Required</span>'
          : "<span>Optional</span>"
      }
    </div>
  `;

    host.appendChild(row);
  };

  $("#saveResponse")?.addEventListener("click", () => {
    const panel = $("#responsePanel");
    const nodeId = panel.dataset.nodeId;

    const node = R.graph.nodes.find((n) => n.id === nodeId);
    if (!node) return;

    const rows = $$("#responseMappings .response-mapping-row");

    const outputs = [];

    for (const row of rows) {
      const output = row.querySelector(".response-output").value.trim();
      const source = row.querySelector(".response-source").value.trim();

      if (!output) {
        R.status("Output field is missing", true);
        return;
      }

      const required = row.dataset.required === "true";

      if (required && !source) {
        R.status(`Required output '${output}' needs a source`, true);
        return;
      }

      if (outputs.includes(output.toLowerCase())) {
        R.status(`Duplicate output: ${output}`, true);
        return;
      }

      outputs.push(output.toLowerCase());
    }

    node.responseMappings = rows
      .map((row) => ({
        id: R.uid("response"),
        output: row.querySelector(".response-output").value.trim(),
        source: row.querySelector(".response-source").value.trim(),
      }))
      .filter((mapping) => mapping.source);

    R.dirtyG = true;
    R.renderGraph();

    panel.classList.add("hidden");
    R.status("Response mappings saved — save workflow changes");
  });

  const closeResponseEditor = () => {
    $("#responsePanel")?.classList.add("hidden");
  };

  $("#closeResponse")?.addEventListener("click", closeResponseEditor);
  $("#cancelResponse")?.addEventListener("click", closeResponseEditor);

  $("#responsePanel")?.addEventListener("click", (event) => {
    if (event.target.id === "responsePanel") {
      closeResponseEditor();
    }
  });

  R.addExpressionRow = (expression = {}) => {
    const host = $("#expressionAssignments");

    const row = document.createElement("div");
    row.className = "expression-row";

    row.innerHTML = `
    <label>
      Output
      <input type="text" class="expression-output"
             placeholder="e.g. result.total"
             value="${esc(expression.output || "")}">
    </label>

    <label>
      Formula
      <input type="text" class="expression-formula"
             placeholder="e.g. ROUND(price * quantity, 2)"
             value="${esc(expression.formula || "")}">
    </label>

    <button type="button" class="remove-expression">×</button>
  `;

    row.querySelector(".remove-expression").addEventListener("click", () => {
      row.remove();
    });

    host.appendChild(row);
  };

  $("#addExpression")?.addEventListener("click", () => {
    R.addExpressionRow();
  });

  $("#saveExpression")?.addEventListener("click", () => {
    const panel = $("#expressionPanel");
    const nodeId = panel.dataset.nodeId;

    const node = R.graph.nodes.find((n) => n.id === nodeId);
    if (!node) return;

    const rows = $$("#expressionAssignments .expression-row");

    const outputs = [];

    for (const row of rows) {
      const output = row.querySelector(".expression-output").value.trim();
      const formula = row.querySelector(".expression-formula").value.trim();

      if (!output || !formula) {
        R.status("Every assignment needs an output and formula", true);
        return;
      }

      if (outputs.includes(output.toLowerCase())) {
        R.status(`Duplicate output: ${output}`, true);
        return;
      }

      outputs.push(output.toLowerCase());
    }

    node.expressions = rows.map((row) => ({
      id: R.uid("expression"),
      output: row.querySelector(".expression-output").value.trim(),
      formula: row.querySelector(".expression-formula").value.trim(),
    }));

    R.dirtyG = true;
    R.renderGraph();

    panel.classList.add("hidden");
    R.status("Expressions saved — save workflow changes");
  });

  const closeExpressionEditor = () => {
    $("#expressionPanel")?.classList.add("hidden");
  };

  $("#closeExpression")?.addEventListener("click", closeExpressionEditor);
  $("#cancelExpression")?.addEventListener("click", closeExpressionEditor);
  $("#expressionPanel")?.addEventListener("click", (event) => {
    if (event.target.id === "expressionPanel") {
      closeExpressionEditor();
    }
  });
  R.renderGraph = () => {
    const host = $("#nodes");
    if (!host) return;
    host.innerHTML = R.graph.nodes
      .map(
        (
          n,
        ) => `<div class="node" data-id="${esc(n.id)}" data-type="${esc(n.type)}" style="left:${Number(n.x) || 0}px;top:${Number(n.y) || 0}px">
      <button type="button" class="remove-node" data-remove="${esc(n.id)}" title="Remove component">×</button>
      <span class="port in"></span><div class="nodehead"><span class="nodeicon">${
        n.type === "decision"
          ? "▦"
          : n.type === "request"
            ? "↳"
            : n.type === "expression"
              ? "ƒx"
              : n.type === "merge"
                ? "⇉"
                : "◉"
      }</span><span><div class="nodetitle">${esc(n.title)}</div><div class="nodesub">${
        n.type === "decision"
          ? "Decision table"
          : n.type === "request"
            ? "Input context"
            : n.type === "expression"
              ? `${(n.expressions || []).length} assignments`
              : n.type === "merge"
                ? `${(n.mergeMappings || []).length} mappings · ${n.mergeMode || "Combine"}`
                : "Output context"
      }</div></span></div>
      ${
        n.type === "decision"
          ? `<button type="button" class="nodefoot" data-edit="${esc(n.id)}">Edit table →</button>`
          : n.type === "expression"
            ? `<button type="button" class="nodefoot" data-expression-edit="${esc(n.id)}">Edit expressions →</button>`
            : n.type === "merge"
              ? `<button type="button" class="nodefoot" data-merge-edit="${esc(n.id)}">Edit Merge →</button>`
              : n.type === "response"
                ? `<button type="button" class="nodefoot" data-response-edit="${esc(n.id)}">Edit response →</button>`
                : ""
      }<span class="port out"></span></div>`,
      )
      .join("");

    host.querySelectorAll(".node").forEach((el) => {
      el.addEventListener("pointerdown", (event) => {
        if (event.target.closest("button") || R.connectMode) return;
        const node = R.graph.nodes.find((n) => n.id === el.dataset.id);
        if (!node) return;
        R.drag = {
          id: node.id,
          x: node.x,
          y: node.y,
          px: event.clientX,
          py: event.clientY,
        };
        el.setPointerCapture(event.pointerId);
      });
      el.addEventListener("click", () => {
        if (!R.connectMode) return;
        if (!R.connectFrom) {
          R.connectFrom = el.dataset.id;
          el.classList.add("selected");
          R.status("Click destination node");
        } else if (R.connectFrom !== el.dataset.id) {
          if (
            !R.graph.connections.some(
              (c) => c.from === R.connectFrom && c.to === el.dataset.id,
            )
          )
            R.graph.connections.push({
              id: R.uid("connection"),
              from: R.connectFrom,
              to: el.dataset.id,
            });
          R.connectMode = false;
          R.connectFrom = null;
          $("#connect").textContent = "Connect nodes";
          R.dirtyG = true;
          R.renderGraph();
          R.status("Unsaved graph changes");
        }
      });
    });

    host.querySelectorAll("[data-edit]").forEach((button) =>
      button.addEventListener("click", async (event) => {
        event.stopPropagation();
        const node = R.graph.nodes.find((n) => n.id === button.dataset.edit);
        if (!node) return;
        node.tableId ||= node.id;
        const table = await R.loadTable(node.tableId, node.title);
        if (node.title !== table.name) {
          node.title = table.name;
          R.dirtyG = true;
          R.renderGraph();
        }
        R.openTableTab(node.tableId);
        R.refreshTestTables();
      }),
    );

    host.querySelectorAll("[data-expression-edit]").forEach((button) =>
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();

        const node = R.graph.nodes.find(
          (n) => n.id === button.dataset.expressionEdit,
        );

        if (!node) return;

        R.openExpressionEditor(node);
      }),
    );

    host.querySelectorAll("[data-response-edit]").forEach((button) =>
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();

        const node = R.graph.nodes.find(
          (n) => n.id === button.dataset.responseEdit,
        );

        if (!node) return;

        R.openResponseEditor(node);
      }),
    );

    host.querySelectorAll("[data-merge-edit]").forEach((button) =>
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();

        const node = R.graph.nodes.find(
          (n) => n.id === button.dataset.mergeEdit,
        );

        if (!node) return;

        R.openMergeEditor(node);
      }),
    );

    host.querySelectorAll("[data-remove]").forEach((button) =>
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = button.dataset.remove;
        R.graph.nodes = R.graph.nodes.filter((n) => n.id !== id);
        R.graph.connections = R.graph.connections.filter(
          (c) => c.from !== id && c.to !== id,
        );
        R.dirtyG = true;
        R.renderGraph();
        R.status("Component removed — save changes");
      }),
    );
    R.wires();
    R.refreshTestTables();
  };

  R.wires = () => {
    const svg = $("#wires");
    const canvas = $("#canvas");

    if (!svg || !canvas) return;

    const nodes = new Map(R.graph.nodes.map((n) => [n.id, n]));

    const width = Math.max(
      canvas.clientWidth,
      ...R.graph.nodes.map((n) => (Number(n.x) || 0) + 240),
      900,
    );

    const height = Math.max(
      canvas.clientHeight,
      ...R.graph.nodes.map((n) => (Number(n.y) || 0) + 140),
      600,
    );

    // Set both SVG attributes and CSS dimensions.
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

    svg.style.width = `${width}px`;
    svg.style.height = `${height}px`;

    svg.innerHTML = R.graph.connections
      .map((c) => {
        const from = nodes.get(c.from);
        const to = nodes.get(c.to);

        if (!from || !to) return "";

        // Node width is 190px; ports are vertically positioned at top: 34px.
        const x1 = Number(from.x) + 190;
        const y1 = Number(from.y) + 38;

        const x2 = Number(to.x);
        const y2 = Number(to.y) + 38;

        const curve = Math.max(40, Math.abs(x2 - x1) * 0.4);

        return `<path class="wire"
            d="M ${x1} ${y1}
               C ${x1 + curve} ${y1},
                 ${x2 - curve} ${y2},
                 ${x2} ${y2}" />`;
      })
      .join("");
  };

  document.addEventListener("pointermove", (event) => {
    if (!R.drag) return;
    const node = R.graph.nodes.find((n) => n.id === R.drag.id);
    if (!node) return;
    node.x = Math.max(0, R.drag.x + event.clientX - R.drag.px);
    node.y = Math.max(0, R.drag.y + event.clientY - R.drag.py);
    const el = document.querySelector(`[data-id="${CSS.escape(node.id)}"]`);
    if (el) {
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
    }
    R.wires();
  });
  document.addEventListener("pointerup", () => {
    if (R.drag) {
      R.dirtyG = true;
      R.status("Unsaved graph changes");
    }
    R.drag = null;
  });

  R.addComponent = (type, x, y) => {
    const labels = {
      request: "Request",
      decision: "Decision Table",
      expression: "Expression",
      merge: "Merge",
      response: "Response",
    };
    const count = R.graph.nodes.filter((n) => n.type === type).length + 1;
    const id = R.uid(type);
    const node = {
      id,
      type,
      title: count === 1 ? labels[type] : `${labels[type]} ${count}`,
      x,
      y,
    };
    if (type === "decision") {
      node.tableId = id;
      R.tables.set(id, R.blankTable(id, node.title));
      R.dirtyTables.add(id);
    }
    if (type === "expression") {
      node.expressions = [];
    }
    if (type === "merge") {
      node.mergeMode = "Combine";
      node.mergeMappings = [];
    }
    R.graph.nodes.push(node);
    R.dirtyG = true;
    R.renderGraph();
    R.status("Component added — save changes");
  };

  document.querySelectorAll("[data-component]").forEach((component) => {
    component.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData("text/plain", component.dataset.component);
      event.dataTransfer.effectAllowed = "copy";
    });
  });
  const canvas = $("#canvas");
  canvas?.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    canvas.classList.add("drop-target");
  });
  canvas?.addEventListener("dragleave", (event) => {
    if (!canvas.contains(event.relatedTarget))
      canvas.classList.remove("drop-target");
  });
  canvas?.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    canvas.classList.remove("drop-target");
    const type = event.dataTransfer.getData("text/plain");
    if (
      !["request", "decision", "expression", "merge", "response"].includes(type)
    )
      return;
    const rect = canvas.getBoundingClientRect();
    R.addComponent(
      type,
      Math.max(0, event.clientX - rect.left + canvas.scrollLeft - 95),
      Math.max(0, event.clientY - rect.top + canvas.scrollTop - 25),
    );
  });

  $("#addNode").addEventListener("click", () => {
    const count = R.graph.nodes.filter((n) => n.type === "decision").length;
    R.addComponent("decision", 250 + (count % 3) * 40, 70 + count * 85);
  });
  $("#connect").addEventListener("click", () => {
    R.connectMode = !R.connectMode;
    R.connectFrom = null;
    $("#connect").textContent = R.connectMode
      ? "Cancel connection"
      : "Connect nodes";
    $$(".node").forEach((n) => n.classList.remove("selected"));
    R.status(R.connectMode ? "Click source node" : "Connection cancelled");
  });
  $("#removeLink").addEventListener("click", () => {
    if (R.graph.connections.length) {
      R.graph.connections.pop();
      R.dirtyG = true;
      R.wires();
      R.status("Connection removed — save changes");
    } else R.status("No connections to remove", true);
  });
  $("#tabs").addEventListener("click", (event) => {
    const button = event.target.closest(".tab");
    if (button && !button.classList.contains("table-tab"))
      R.setTab(button.dataset.tab);
  });
})();
