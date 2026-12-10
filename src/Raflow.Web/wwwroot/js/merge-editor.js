(() => {
  const R = window.Raflow;
  const { $, esc } = R;

  function getMergeSources(nodeId) {
    const groups = [
      { label: "Input Schema", items: [] },
      { label: "Workflow Variables", items: [] },
      { label: "Workflow Constants", items: [] },
      { label: "Upstream Decision Outputs", items: [] },
      { label: "Upstream Expression Outputs", items: [] },
    ];

    const usedPaths = new Set();

    const addSource = (index, path, label, type = "") => {
      if (!path || usedPaths.has(path)) return;
      usedPaths.add(path);
      groups[index].items.push({ path, label: label || path, type });
    };

    (R.getSchemaFields?.("input") || []).forEach((field) => {
      addSource(0, field.path, field.path, field.type);
    });

    (R.getWorkflowVariables?.() || []).forEach((variable) => {
      addSource(1, variable.name, variable.name, variable.dataType || "");
    });

    (R.getWorkflowConstants?.() || []).forEach((constant) => {
      addSource(2, constant.name, constant.name, constant.dataType || "");
    });

    const incoming = new Map();

    (R.graph.connections || []).forEach((connection) => {
      if (!incoming.has(connection.to)) {
        incoming.set(connection.to, []);
      }
      incoming.get(connection.to).push(connection.from);
    });

    const decisionNumbers = new Map(
      R.graph.nodes
        .filter((node) => node.type === "decision")
        .map((node, index) => [node.id, index + 1]),
    );

    const getDecisionName = (node) => {
      const number = decisionNumbers.get(node.id);
      return node.title?.trim() || `Decision ${number}`;
    };

    const visited = new Set();

    const visitPrevious = (id) => {
      for (const previousId of incoming.get(id) || []) {
        if (visited.has(previousId)) continue;
        visited.add(previousId);
        visitPrevious(previousId);
      }
    };

    visitPrevious(nodeId);

    for (const previousNode of R.graph.nodes) {
      if (!visited.has(previousNode.id)) continue;

      if (previousNode.type === "decision") {
        const table = R.tables?.get(previousNode.tableId || previousNode.id);

        (table?.outputs || []).forEach((output) => {
          const source = `${previousNode.id}.${output.source}`;
          const decisionName = getDecisionName(previousNode);

          addSource(
            3,
            source,
            `${decisionName} — ${output.label || output.source}`,
          );
        });

        // COLLECT results are stored under the decision node ID.
        // The complete Decision output is stored under the decision node ID.
        // FIRST, UNIQUE and PRIORITY produce an Object; COLLECT produces an Array.
        const hitPolicy = (table?.hitPolicy || "FIRST").toUpperCase();
        const resultType = hitPolicy === "COLLECT" ? "Array" : "Object";

        addSource(
          3,
          previousNode.id,
          `${getDecisionName(previousNode)} — Complete output`,
          resultType,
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
            addSource(4, mapping.destination, mapping.destination);
          }
        });
      }
    }

    return groups.filter((group) => group.items.length);
  }

  R.openMergeEditor = (node) => {
    const panel = $("#mergePanel");
    if (!panel) return;

    panel.dataset.nodeId = node.id;
    $("#mergeMode").value = node.mergeMode || "Combine";

    const host = $("#mergeMappings");
    host.innerHTML = "";

    const groups = getMergeSources(node.id);

    (node.mergeMappings || []).forEach((mapping) => {
      R.addMergeMappingRow(mapping, groups);
    });

    panel.classList.remove("hidden");
  };

  R.addMergeMappingRow = (mapping = {}, groups = []) => {
    const host = $("#mergeMappings");
    const row = document.createElement("div");

    row.className = "merge-mapping-row";

    const options = groups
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
      .join("");

    row.innerHTML = `
  <label>
    Source
    <select class="merge-source">
      <option value="">Select a source...</option>
      ${options}
      ${
        mapping.source &&
        !groups.some((g) => g.items.some((i) => i.path === mapping.source))
          ? `<option value="${esc(mapping.source)}" selected>
               Previously saved: ${esc(mapping.source)}
             </option>`
          : ""
      }
    </select>
  </label>

  <label>
    Item Path
    <input class="merge-item-path"
      type="text"
      placeholder="e.g. result1.value"
      value="${esc(mapping.itemPath || mapping.ItemPath || "")}">
  </label>

  <label>
    Destination
    <input class="merge-destination"
      type="text"
      placeholder="e.g. results"
      value="${esc(mapping.destination || "")}">
  </label>

  <button type="button" class="remove-merge-mapping">×</button>
`;

    row.querySelector(".remove-merge-mapping").addEventListener("click", () => {
      row.remove();
    });

    host.appendChild(row);
  };

  $("#addMergeMapping")?.addEventListener("click", () => {
    const nodeId = $("#mergePanel").dataset.nodeId;
    R.addMergeMappingRow({}, getMergeSources(nodeId));
  });

  $("#saveMerge")?.addEventListener("click", () => {
    const panel = $("#mergePanel");
    const node = R.graph.nodes.find((n) => n.id === panel.dataset.nodeId);

    if (!node) return;

    const rows = [
      ...$("#mergeMappings").querySelectorAll(".merge-mapping-row"),
    ];
    const mappings = [];

    for (const row of rows) {
      const source = row.querySelector(".merge-source").value.trim();
      const destination = row.querySelector(".merge-destination").value.trim();

      if (!source || !destination) {
        R.status("Every Merge mapping needs a source and destination.", true);
        return;
      }

      const itemPath = row.querySelector(".merge-item-path").value.trim();

      mappings.push({
        id: R.uid("merge"),
        source,
        destination,
        itemPath,
      });
    }

    node.mergeMode = $("#mergeMode").value;
    node.mergeMappings = mappings;

    R.dirtyG = true;
    R.renderGraph();

    panel.classList.add("hidden");
    R.status("Merge mappings saved — save workflow changes");
  });

  const close = () => $("#mergePanel")?.classList.add("hidden");

  $("#closeMerge")?.addEventListener("click", close);
  $("#cancelMerge")?.addEventListener("click", close);

  $("#mergePanel")?.addEventListener("click", (event) => {
    if (event.target.id === "mergePanel") close();
  });
})();
