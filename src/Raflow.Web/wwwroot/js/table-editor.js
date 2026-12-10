(() => {
  const R = window.Raflow,
    { $, $$, esc } = R;

  R.loadTable = async (id, title) => {
    if (R.tables.has(id)) return R.tables.get(id);
    try {
      R.tables.set(
        id,
        R.normalizeTable(
          await R.api(`/api/tables/${encodeURIComponent(id)}`),
          id,
        ),
      );
    } catch (error) {
      R.tables.set(id, R.blankTable(id, title || "Decision table"));
      R.status(`API unavailable; editing local table (${error.message})`, true);
    }
    return R.tables.get(id);
  };

  R.getPreviousNodeOutputs = (tableId) => {
    const currentNode = R.graph.nodes.find(
      (node) =>
        node.type === "decision" && (node.tableId || node.id) === tableId,
    );

    if (!currentNode) return [];

    const incoming = new Map();

    R.graph.connections.forEach((connection) => {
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

    visitPrevious(currentNode.id);

    const outputs = [];

    for (const node of R.graph.nodes) {
      if (!visited.has(node.id)) continue;

      if (node.type !== "decision") continue;

      const previousTable = R.tables.get(node.tableId || node.id);

      if (!previousTable) continue;

      for (const column of previousTable.outputs || []) {
        outputs.push({
          path: column.source,
          label: column.label,
          nodeTitle: node.title || "Decision table",
        });
      }
    }

    return outputs;
  };

  R.markTableDirty = (id) => {
    R.dirtyTables.add(id);
    R.status("Unsaved decision-table changes");
  };

  R.syncTableName = (tableId, newName) => {
    const name = newName.trim() || "Decision table";
    const table = R.tables.get(tableId);
    if (table) table.name = name;
    const node = R.graph.nodes.find(
      (n) => n.type === "decision" && (n.tableId || n.id) === tableId,
    );
    if (node && node.title !== name) {
      node.title = name;
      R.dirtyG = true;
      R.renderGraph();
    }
    const tabLabel = $(
      `#tabs .tab[data-tab="${CSS.escape(`table:${tableId}`)}"] span.tab-title`,
    );
    if (tabLabel) tabLabel.textContent = name;
    R.refreshTestTables?.();
  };

  R.setTab = (key) => {
    R.activeTab = key;
    $$("#tabs .tab").forEach((button) =>
      button.classList.toggle("active", button.dataset.tab === key),
    );
    $$(".main > .panel, #tablePanels > .panel").forEach((panel) => {
      const panelKey = panel.dataset.panel || panel.id;
      panel.classList.toggle("hidden", panelKey !== key);
    });
    if (key === "flow") R.wires();
  };

  R.openTableTab = (id) => {
    const key = `table:${id}`;
    let button = $(`#tabs .tab[data-tab="${CSS.escape(key)}"]`);
    if (!button) {
      button = document.createElement("button");
      button.className = "tab table-tab";
      button.dataset.tab = key;
      button.innerHTML = `<span class="tab-title">${esc(R.tables.get(id)?.name || "Decision table")}</span><span class="tab-close" role="button" aria-label="Close tab" title="Close tab">×</span>`;
      button.addEventListener("click", (event) => {
        if (event.target.closest(".tab-close")) {
          event.stopPropagation();
          button.remove();
          $(`#tablePanels [data-panel="${CSS.escape(key)}"]`)?.remove();
          R.setTab("flow");
          return;
        }
        R.setTab(key);
      });
      $("#tabs").appendChild(button);
    }
    let panel = $(`#tablePanels [data-panel="${CSS.escape(key)}"]`);
    if (!panel) {
      panel = document.createElement("section");
      panel.className = "panel hidden table-editor";
      panel.dataset.panel = key;
      panel.innerHTML = `<div class="table-editor-content"><p>Loading decision table…</p></div>`;
      $("#tablePanels").appendChild(panel);
    }
    R.setTab(key);
    R.renderTableEditor(id);
  };

  const outputPathFor = (label, columns, currentId = null) => {
    const name =
      (label || "output")
        .trim()
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[^a-zA-Z0-9]+(.)?/g, (_, char) =>
          char ? char.toUpperCase() : "",
        )
        .replace(/^[A-Z]/, (char) => char.toLowerCase()) || "output";

    let candidate = name;
    let number = 2;

    while (
      columns.some(
        (column) =>
          column.id !== currentId && column.source === `result.${candidate}`,
      )
    ) {
      candidate = `${name}${number++}`;
    }

    return `result.${candidate}`;
  };

  R.getPreviousNodeOutputs = (tableId) => {
    const currentNode = R.graph.nodes.find(
      (node) =>
        node.type === "decision" && (node.tableId || node.id) === tableId,
    );

    if (!currentNode) return [];

    const incoming = new Map();

    R.graph.connections.forEach((connection) => {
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

    visitPrevious(currentNode.id);

    const outputs = [];

    for (const node of R.graph.nodes) {
      if (!visited.has(node.id)) continue;

      // Expression outputs
      if (node.type === "expression") {
        for (const expression of node.expressions || []) {
          if (!expression.output) continue;

          outputs.push({
            path: expression.output,
            label: expression.output,
            nodeTitle: node.title || "Expression",
          });
        }
      }

      // Decision table outputs
      if (node.type === "decision") {
        const previousTable = R.tables.get(node.tableId || node.id);
        if (!previousTable) continue;

        for (const column of previousTable.outputs || []) {
          if (!column.source) continue;

          outputs.push({
            path: column.source,
            label: column.label,
            nodeTitle: node.title || "Decision table",
          });
        }
      }
    }

    return [
      ...new Map(outputs.map((output) => [output.path, output])).values(),
    ];
  };

  const conditionOperators = [
    { value: "*", label: "Any" },
    { value: "=", label: "= Equal to" },
    { value: "!=", label: "!= Not equal" },
    { value: ">", label: "> Greater than" },
    { value: ">=", label: ">= Greater or equal" },
    { value: "<", label: "< Less than" },
    { value: "<=", label: "<= Less or equal" },
    { value: "IN", label: "IN" },
    { value: "NOT IN", label: "NOT IN" },
    { value: "CONTAINS", label: "CONTAINS" },
    { value: "NOT CONTAINS", label: "NOT CONTAINS" },
    { value: "IS NULL", label: "IS NULL" },
    { value: "IS NOT NULL", label: "IS NOT NULL" },
  ];

  function parseCondition(condition) {
    const value = String(condition ?? "*").trim();

    if (!value || value === "*") {
      return { operator: "*", value: "" };
    }

    const operators = [
      "IS NOT NULL",
      "IS NULL",
      "NOT CONTAINS",
      "CONTAINS",
      "NOT IN",
      "IN",
      ">=",
      "<=",
      "!=",
      ">",
      "<",
      "=",
    ];

    const operator = operators.find(
      (op) =>
        value.toUpperCase() === op || value.toUpperCase().startsWith(op + " "),
    );

    if (operator) {
      return {
        operator,
        value: value.slice(operator.length).trim(),
      };
    }

    // Legacy plain-text conditions mean equality.
    return { operator: "=", value };
  }

  function buildCondition(operator, value) {
    if (operator === "*") return "*";

    if (operator === "IS NULL" || operator === "IS NOT NULL") {
      return operator;
    }

    return `${operator} ${value.trim()}`.trim();
  }

  function renderConditionEditor(condition, attributes) {
    const parsed = parseCondition(condition);
    const noValue = ["*", "IS NULL", "IS NOT NULL"].includes(parsed.operator);

    return `
    <div class="condition-editor">
      <select ${attributes} data-condition-part="operator">
        ${conditionOperators
          .map(
            (op) => `
          <option value="${esc(op.value)}"
            ${parsed.operator === op.value ? "selected" : ""}>
            ${esc(op.label)}
          </option>
        `,
          )
          .join("")}
      </select>

      <input
        ${attributes}
        data-condition-part="value"
        value="${esc(parsed.value)}"
        placeholder="Enter value"
        ${noValue ? "disabled" : ""}>
    </div>
  `;
  }

  function updateConditionEditor(editor) {
    const operator = editor.querySelector('[data-condition-part="operator"]');
    const value = editor.querySelector('[data-condition-part="value"]');

    if (!operator || !value) return;

    value.disabled = ["*", "IS NULL", "IS NOT NULL"].includes(operator.value);
  }

  R.renderTableEditor = (id) => {
    const table = R.tables.get(id),
      key = `table:${id}`;
    const panel = $(`#tablePanels [data-panel="${CSS.escape(key)}"]`);
    if (!table || !panel) return;
    const tabTitle = $(`#tabs .tab[data-tab="${CSS.escape(key)}"] .tab-title`);
    if (tabTitle) tabTitle.textContent = table.name || "Decision table";

    const columnConfig = (kind, columns) => {
      const isInput = kind === "inputs";

      const schemaFields = isInput ? R.getSchemaFields?.("input") || [] : [];

      const variables = isInput ? R.getWorkflowVariables?.() || [] : [];

      const constants = isInput ? R.getWorkflowConstants?.() || [] : [];

      const contextOutputs = isInput ? R.getPreviousNodeOutputs(id) : [];

      return `
    <div class="column-heading">
      <h3>${isInput ? "Input columns" : "Output columns"}</h3>
      <button type="button"
        data-action="add-column"
        data-kind="${kind}"
        data-table="${esc(id)}">
        ＋ Add ${isInput ? "input" : "output"}
      </button>
    </div>

    <div class="column-list">
      ${columns
        .map((column) => {
          const bindingSource = column.bindingSource || "Custom";

          const bindingValue =
            bindingSource === "InputSchema"
              ? `schema:${column.schemaFieldId || ""}`
              : bindingSource === "Variable"
                ? `variable:${column.source}`
                : bindingSource === "Constant"
                  ? `constant:${column.source}`
                  : bindingSource === "WorkflowContext"
                    ? `context:${column.source}`
                    : "";

          return `
<div class="column-config">            <label>
              Label
              <input
                data-edit="column"
                data-table="${esc(id)}"
                data-kind="${kind}"
                data-col="${esc(column.id)}"
                data-prop="label"
                value="${esc(column.label || "")}">
            </label>

            ${
              isInput
                ? `
      <label>
        Input binding
        <select
          data-edit="column-binding"
          data-table="${esc(id)}"
          data-kind="${kind}"
          data-col="${esc(column.id)}">
          <option value="" ${!bindingValue ? "selected" : ""} disabled>
            Select a source...
          </option>

          <optgroup label="Input Schema">
            ${schemaFields
              .map(
                (field) => `
              <option
                value="schema:${esc(field.id)}"
                ${bindingValue === `schema:${field.id}` ? "selected" : ""}>
                ${esc(field.path)} (${esc(field.type)})
              </option>
            `,
              )
              .join("")}
          </optgroup>

          <optgroup label="Variables">
            ${variables
              .map(
                (variable) => `
              <option
                value="variable:${esc(variable.name)}"
                ${bindingValue === `variable:${variable.name}` ? "selected" : ""}>
                ${esc(variable.name)} (${esc(variable.dataType)})
              </option>
            `,
              )
              .join("")}
          </optgroup>

          <optgroup label="Constants">
            ${constants
              .map(
                (constant) => `
              <option
                value="constant:${esc(constant.name)}"
                ${bindingValue === `constant:${constant.name}` ? "selected" : ""}>
                ${esc(constant.name)} (${esc(constant.dataType)})
              </option>
            `,
              )
              .join("")}
          </optgroup>

          <optgroup label="Previous node outputs">
  ${contextOutputs
    .map(
      (output) => `
        <option
  value="context:${esc(output.path)}"
  ${bindingValue === `context:${output.path}` ? "selected" : ""}>
          ${esc(output.path)} — ${esc(output.nodeTitle)}
        </option>
      `,
    )
    .join("")}
</optgroup>
        </select>
            </label>
    `
                : `
  <label>
    Output path
    <input
      data-edit="column"
      data-table="${esc(id)}"
      data-kind="${kind}"
      data-col="${esc(column.id)}"
      data-prop="source"
      value="${esc(column.source || "")}">
  </label>
`
            }

            <button
              type="button"
              class="danger"
              title="Remove column"
              data-action="remove-column"
              data-table="${esc(id)}"
              data-kind="${kind}"
              data-col="${esc(column.id)}">
              ×
            </button>
          </div>
        `;
        })
        .join("")}

      ${
        columns.length
          ? ""
          : `
        <p class="empty-note">
          No ${kind} yet. Add a column to select a source.
        </p>
      `
      }
    </div>
  `;
    };

    const allColumns = [
      ...table.inputs.map((c) => ({ ...c, kind: "inputs" })),
      ...table.outputs.map((c) => ({ ...c, kind: "outputs" })),
    ];

    const conditionGroupsEditor = (rule, ri) => {
      return `
    <td colspan="${Math.max(table.inputs.length, 1)}">
      <div class="condition-groups">
        ${rule.conditionGroups
          .map((group, gi) => {
            // Convert legacy groups to the new row structure for display.
            const items = group.items?.length
              ? group.items
              : Object.entries(group.conditions || {}).map(
                  ([columnId, condition]) => ({
                    id: R.uid("condition"),
                    columnId,
                    condition,
                    nextOperator: group.operator || "AND",
                  }),
                );

            return `
              <div class="condition-group">
                <div class="condition-group-heading">
                  <strong>Group ${gi + 1}</strong>

                  <button type="button" class="danger"
                    data-action="remove-group"
                    data-table="${esc(id)}"
                    data-rule="${ri}"
                    data-group="${gi}">×</button>
                </div>

                ${items
                  .map(
                    (item, ci) => `
                  <div class="condition-row">
                    <select
                      data-edit="condition-column"
                      data-table="${esc(id)}"
                      data-rule="${ri}"
                      data-group="${gi}"
                      data-condition="${ci}">
                      ${table.inputs
                        .map(
                          (col) => `
                        <option value="${esc(col.id)}"
                          ${item.columnId === col.id ? "selected" : ""}>
                          ${esc(col.label)}
                        </option>
                      `,
                        )
                        .join("")}
                    </select>

                    ${renderConditionEditor(
                      item.condition,
                      `data-table="${esc(id)}"
                       data-rule="${ri}"
                       data-group="${gi}"
                       data-condition="${ci}"
                       data-edit="condition-value"`,
                    )}

                    <button type="button" class="danger"
                      data-action="remove-condition"
                      data-table="${esc(id)}"
                      data-rule="${ri}"
                      data-group="${gi}"
                      data-condition="${ci}">×</button>

                    ${
                      ci < items.length - 1
                        ? `
                      <select
                        data-edit="condition-operator"
                        data-table="${esc(id)}"
                        data-rule="${ri}"
                        data-group="${gi}"
                        data-condition="${ci}">
                        <option value="AND" ${(item.nextOperator || "AND") === "AND" ? "selected" : ""}>AND</option>
                        <option value="OR" ${(item.nextOperator || "AND") === "OR" ? "selected" : ""}>OR</option>
                      </select>
                    `
                        : ""
                    }
                  </div>
                `,
                  )
                  .join("")}

                <button type="button"
                  data-action="add-condition"
                  data-table="${esc(id)}"
                  data-rule="${ri}"
                  data-group="${gi}">
                  ＋ Add condition
                </button>

                ${
                  gi < rule.conditionGroups.length - 1
                    ? `
                  <label>
                    Combine with next group
                    <select
                      data-edit="group-next-operator"
                      data-table="${esc(id)}"
                      data-rule="${ri}"
                      data-group="${gi}">
                      <option value="AND" ${(group.nextGroupOperator || "OR") === "AND" ? "selected" : ""}>AND</option>
                      <option value="OR" ${(group.nextGroupOperator || "OR") === "OR" ? "selected" : ""}>OR</option>
                    </select>
                  </label>
                `
                    : ""
                }
              </div>
            `;
          })
          .join("")}

        <button type="button"
          data-action="add-group"
          data-table="${esc(id)}"
          data-rule="${ri}">
          ＋ Add group
        </button>
      </div>
    </td>`;
    };

    panel.innerHTML = `<div class="heading">
  <div>
    <h1>Decision table</h1>
    <p>Define how matching rules are evaluated.</p>
  </div>

  <div class="table-settings">
    <label class="table-name">
      Table name
      <input data-edit="name" data-table="${esc(id)}" value="${esc(table.name)}">
    </label>
    <br />
    <label>
      Hit policy
      <select data-edit="hit-policy" data-table="${esc(id)}">
        ${["FIRST", "UNIQUE", "PRIORITY", "COLLECT"]
          .map(
            (policy) =>
              `<option value="${policy}" ${table.hitPolicy === policy ? "selected" : ""}>${policy}</option>`,
          )
          .join("")}
      </select>
    </label>
  </div>
</div>
      <div class="schema-grid">${columnConfig("inputs", table.inputs)}${columnConfig("outputs", table.outputs)}</div>
      <div class="heading rules-heading">
  <div>
    <h2>Rules</h2>
    <p>Conditions match input paths; output cells set output paths.</p>
  </div>
  <div class="table-actions">
    <button type="button" data-action="import-csv" data-table="${esc(id)}">
      Import CSV
    </button>
    <button type="button" data-action="export-csv" data-table="${esc(id)}">
      Export CSV
    </button>
    <button type="button" data-action="import-excel" data-table="${esc(id)}">
      Import Excel
    </button>
    <button type="button" data-action="export-excel" data-table="${esc(id)}">
      Export Excel
    </button>
    <button type="button" data-action="add-rule" data-table="${esc(id)}">
      ＋ Add rule
    </button>
    <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      data-csv-file="${esc(id)}" hidden>
  </div>
</div>
      
<div class="tablewrap dynamic-rules"><table><thead><tr><th rowspan="2">#</th>${table.hitPolicy === "PRIORITY" ? `<th rowspan="2" class="priority-heading">Priority</th>` : ""}${table.inputs.length ? `<th colspan="${table.inputs.length}">INPUT CONDITIONS</th>` : ""}${table.outputs.length ? `<th colspan="${table.outputs.length}">OUTPUT VALUES</th>` : ""}<th rowspan="2"></th></tr><tr>${allColumns
      .map(
        (c) => `
  <th>
    <span>${esc(c.label)}</span>
    <small>${esc(c.source || "")}</small>
  </th>
`,
      )
      .join("")}</tr></thead>
<tbody>${table.rules
      .map(
        (rule, ri) =>
          `<tr><td>${ri + 1}</td>${
            table.hitPolicy === "PRIORITY"
              ? `<td class="priority-cell">
  <div class="priority-control">
    <button type="button"
      class="priority-step"
      data-action="priority-down"
      data-table="${esc(id)}"
      data-rule="${ri}"
      aria-label="Decrease priority">−</button>

    <input class="priority-value"
      type="number"
      min="0"
      step="1"
      aria-label="Rule ${ri + 1} priority"
      data-edit="priority"
      data-table="${esc(id)}"
      data-rule="${ri}"
      value="${Number.isInteger(rule.priority) ? rule.priority : 0}">

    <button type="button"
      class="priority-step"
      data-action="priority-up"
      data-table="${esc(id)}"
      data-rule="${ri}"
      aria-label="Increase priority">+</button>
  </div>
</td>`
              : ""
          }${
            rule.conditionGroups?.length
              ? conditionGroupsEditor(rule, ri)
              : table.inputs
                  .map(
                    (c, ci) => `
            <td>
              ${renderConditionEditor(
                rule.inputs[c.id] ?? "*",
                `data-table="${esc(id)}"
                data-rule="${ri}"
                data-kind="inputs"
                data-col="${esc(c.id)}"
                data-edit="rule-condition"`,
              )}
              ${
                ci === 0
                  ? `<button type="button"
                      data-action="convert-to-groups"
                      data-table="${esc(id)}"
                      data-rule="${ri}">
                      ＋ Use AND / OR groups
                    </button>`
                  : ""
              }
            </td>
          `,
                  )
                  .join("")
          }${table.outputs.map((c) => `<td><input aria-label="${esc(c.label)} output" data-edit="rule" data-table="${esc(id)}" data-rule="${ri}" data-kind="outputs" data-col="${esc(c.id)}" value="${esc(rule.outputs[c.id] ?? "")}"></td>`).join("")}<td><button type="button" class="danger" data-action="remove-rule" data-table="${esc(id)}" data-rule="${ri}">×</button></td></tr>`,
      )
      .join("")}</tbody></table></div>

      <p class="count">${table.rules.length} rules · ${table.inputs.length} inputs · ${table.outputs.length} outputs</p>`;
  };

  function tableToCsv(table) {
    const headers = [
      ...table.inputs.map((c) => `INPUT: ${c.label} [${c.source}]`),
      ...table.outputs.map((c) => `OUTPUT: ${c.label} [${c.source}]`),
    ];

    const rows = [
      ["Table", table.name],
      headers,
      ...table.rules.map((rule) => [
        ...table.inputs.map((c) => rule.inputs[c.id] ?? "*"),
        ...table.outputs.map((c) => rule.outputs[c.id] ?? ""),
      ]),
    ];

    return rows
      .map((row) =>
        row
          .map((value) => {
            let text = String(value ?? "");

            // Avoid spreadsheet formula injection.
            if (/^[\s]*[=+\-@]/.test(text)) {
              text = "'" + text;
            }

            return `"${text.replace(/"/g, '""')}"`;
          })
          .join(","),
      )
      .join("\r\n");
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;

    text = text.replace(/^\uFEFF/, "");

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (ch === '"' && quoted && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = !quoted;
      } else if (ch === "," && !quoted) {
        row.push(cell);
        cell = "";
      } else if ((ch === "\n" || ch === "\r") && !quoted) {
        if (ch === "\r" && next === "\n") i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }

    row.push(cell);
    rows.push(row);

    if (quoted) {
      throw new Error("CSV contains an unclosed quoted field.");
    }

    return rows.filter((r) => r.some((v) => v.trim() !== ""));
  }

  function downloadCsv(table) {
    const csv = "\uFEFF" + tableToCsv(table);
    const blob = new Blob([csv], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download =
      (table.name || "decision-table").replace(/[\\/:*?"<>|]/g, "_") + ".csv";

    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function importRowsIntoTable(table, rows) {
    if (!rows || rows.length < 3 || rows[0][0] !== "Table") {
      throw new Error(
        "Invalid file. Expected a RuleFlow-exported CSV or Excel file.",
      );
    }

    const name = String(rows[0][1] || table.name);
    const headers = rows[1];
    const inputCount = table.inputs.length;
    const outputCount = table.outputs.length;

    if (headers.length !== inputCount + outputCount) {
      throw new Error(
        "The number of file columns does not match this decision table.",
      );
    }

    const expectedHeaders = [
      ...table.inputs.map((c) => `INPUT: ${c.label} [${c.source}]`),
      ...table.outputs.map((c) => `OUTPUT: ${c.label} [${c.source}]`),
    ];

    if (!expectedHeaders.every((header, i) => header === headers[i])) {
      throw new Error("File headers do not match the current table columns.");
    }

    const rules = rows.slice(2).map((row, index) => {
      if (row.length !== headers.length) {
        throw new Error(
          `Row ${index + 3} has ${row.length} cells; expected ${headers.length}.`,
        );
      }

      return {
        inputs: Object.fromEntries(
          table.inputs.map((c, i) => [c.id, String(row[i] ?? "*")]),
        ),
        outputs: Object.fromEntries(
          table.outputs.map((c, i) => [
            c.id,
            String(row[inputCount + i] ?? ""),
          ]),
        ),
      };
    });

    if (
      !confirm(
        `Replace the rules in "${table.name}" with ${rules.length} imported rules?`,
      )
    ) {
      return false;
    }

    table.rules = rules;
    table.name = name;

    return true;
  }

  $("#tablePanels").addEventListener("change", (event) => {
    const field = event.target.closest("[data-edit]");
    if (!field) return;

    const id = field.dataset.table;
    const table = R.tables.get(id);
    if (!table) return;

    if (field.dataset.edit === "hit-policy") {
      table.hitPolicy = field.value;
      R.renderTableEditor(id);
    } else if (field.dataset.edit === "name") {
      const name = field.value.trim() || "Decision table";
      field.value = name;
      table.name = name;
      R.syncTableName(id, name);
    } else if (field.dataset.edit === "column-binding") {
      console.log("BINDING CHANGE:", field.value);
      console.log("TABLE BEFORE:", JSON.stringify(table.inputs));
      const col = table[field.dataset.kind].find(
        (c) => c.id === field.dataset.col,
      );

      if (!col) return;

      const [sourceType, sourceId] = field.value.split(":");

      if (sourceType === "schema") {
        const schemaName = field.dataset.kind === "inputs" ? "input" : "output";
        const schemaFields = R.getSchemaFields?.(schemaName) || [];
        const selectedField = schemaFields.find((item) => item.id === sourceId);

        if (!selectedField) return;

        col.bindingSource =
          field.dataset.kind === "inputs" ? "InputSchema" : "OutputSchema";
        col.schemaFieldId = selectedField.id;
        col.source = selectedField.path;
        col.dataType = selectedField.type;
        col.itemType = selectedField.itemType || null;
        col.label = selectedField.name;
      } else if (sourceType === "variable") {
        const variable = (R.getWorkflowVariables?.() || []).find(
          (item) => item.name === sourceId,
        );

        if (!variable) return;

        col.bindingSource = "Variable";
        col.schemaFieldId = null;
        col.source = variable.name;
        col.dataType = variable.dataType;
        col.itemType = null;
      } else if (sourceType === "constant") {
        const constant = (R.getWorkflowConstants?.() || []).find(
          (item) => item.name === sourceId,
        );

        if (!constant) return;

        col.bindingSource = "Constant";
        col.schemaFieldId = null;
        col.source = constant.name;
        col.dataType = constant.dataType;
        col.itemType = null;
      } else if (sourceType === "context") {
        col.bindingSource = "WorkflowContext";
        col.schemaFieldId = null;
        col.source = sourceId;
        col.label = sourceId;
        col.itemType = null;
      } else {
        col.bindingSource = "Custom";
        col.schemaFieldId = null;
      }
      console.log("TABLE AFTER:", JSON.stringify(table.inputs));
      R.renderTableEditor(id);
    } else if (field.dataset.edit === "column") {
      const col = table[field.dataset.kind].find(
        (c) => c.id === field.dataset.col,
      );

      if (col) {
        col[field.dataset.prop] = field.value.trim();
      }

      R.renderTableEditor(id);
    } else if (field.dataset.edit === "priority") {
      const rule = table.rules[Number(field.dataset.rule)];
      if (rule) rule.priority = Math.max(0, parseInt(field.value, 10) || 0);
    } else if (
      field.dataset.edit === "condition-column" ||
      field.dataset.edit === "condition-value" ||
      field.dataset.edit === "condition-operator" ||
      field.dataset.edit === "group-next-operator"
    ) {
      const rule = table.rules[Number(field.dataset.rule)];
      const group = rule?.conditionGroups?.[Number(field.dataset.group)];

      if (!group) return;

      // Upgrade a legacy group to the new structure.
      if (!group.items?.length) {
        group.items = Object.entries(group.conditions || {}).map(
          ([columnId, condition]) => ({
            id: R.uid("condition"),
            columnId,
            condition,
            nextOperator: group.operator || "AND",
          }),
        );
      }

      if (field.dataset.edit === "group-next-operator") {
        group.nextGroupOperator = field.value;
      } else {
        const item = group.items[Number(field.dataset.condition)];
        if (!item) return;

        if (field.dataset.edit === "condition-column") {
          item.columnId = field.value;
        } else if (field.dataset.edit === "condition-value") {
          const editor = field.closest(".condition-editor");
          const operator = editor?.querySelector(
            '[data-condition-part="operator"]',
          )?.value;
          const value =
            editor?.querySelector('[data-condition-part="value"]')?.value ?? "";

          item.condition = buildCondition(operator, value);
        } else if (field.dataset.edit === "condition-operator") {
          item.nextOperator = field.value;
        }
      }

      // New structure is now authoritative for this group.
      group.conditions = {};
      R.renderTableEditor(id);
    } else if (
      field.dataset.edit === "rule-condition" ||
      field.dataset.edit === "group-condition"
    ) {
      const editor = field.closest(".condition-editor");
      if (!editor) return;

      const operator = editor.querySelector(
        '[data-condition-part="operator"]',
      )?.value;

      const value =
        editor.querySelector('[data-condition-part="value"]')?.value ?? "";

      updateConditionEditor(editor);

      const condition = buildCondition(operator, value);

      if (field.dataset.edit === "rule-condition") {
        const rule = table.rules[Number(field.dataset.rule)];

        if (rule) {
          rule.inputs[field.dataset.col] = condition;
        }
      } else {
        const rule = table.rules[Number(field.dataset.rule)];
        const group = rule?.conditionGroups?.[Number(field.dataset.group)];

        if (group) {
          group.conditions[field.dataset.col] = condition;
        }
      }

      R.markTableDirty(id);
    } else if (field.dataset.edit === "rule") {
      const rule = table.rules[Number(field.dataset.rule)];
      if (rule) rule[field.dataset.kind][field.dataset.col] = field.value;
    }

    R.markTableDirty(id);
  });

  $("#tablePanels").addEventListener("change", async (event) => {
    const fileInput = event.target.closest("[data-csv-file]");
    if (!fileInput || !fileInput.files.length) return;

    const id = fileInput.dataset.csvFile;
    const table = R.tables.get(id);
    const file = fileInput.files[0];

    try {
      if (!table) throw new Error("Decision table not found.");

      const extension = file.name.split(".").pop().toLowerCase();
      const importType = fileInput.dataset.importType || "csv";

      if (importType === "excel" && extension !== "xlsx") {
        throw new Error("Please select an Excel .xlsx file.");
      }

      if (importType === "csv" && extension !== "csv") {
        throw new Error("Please select a CSV .csv file.");
      }
      let rows;

      if (extension === "csv") {
        rows = parseCsv(await file.text());
      } else if (extension === "xlsx") {
        if (typeof XLSX === "undefined") {
          throw new Error(
            "Excel library did not load. Refresh the page and try again.",
          );
        }

        const buffer = await file.arrayBuffer();
        const workbook = XLSX.read(buffer, { type: "array" });

        if (!workbook.SheetNames.length) {
          throw new Error("The Excel file contains no worksheets.");
        }

        const worksheet = workbook.Sheets[workbook.SheetNames[0]];

        rows = XLSX.utils.sheet_to_json(worksheet, {
          header: 1,
          defval: "",
          raw: false,
        });

        rows = rows.filter((row) =>
          row.some((value) => String(value).trim() !== ""),
        );
      } else {
        throw new Error("Please select a .csv or .xlsx file.");
      }

      if (importRowsIntoTable(table, rows)) {
        R.markTableDirty(id);
        R.renderTableEditor(id);
        R.status("File imported. Save your changes to persist them.");
      }
    } catch (error) {
      alert(`Import failed: ${error.message}`);
    } finally {
      fileInput.value = "";
    }
  });

  $("#tablePanels").addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const { action, table: id, kind, col, rule: ruleIndex } = button.dataset;
    const table = R.tables.get(id);
    if (!table) return;

    if (action === "convert-to-groups") {
      const rule = table.rules[Number(ruleIndex)];

      if (rule) {
        rule.conditionGroups = [
          {
            operator: "AND",
            conditions: {},
            items: table.inputs.map((column) => ({
              id: R.uid("condition"),
              columnId: column.id,
              condition: rule.inputs[column.id] ?? "*",
              nextOperator: "AND",
            })),
            nextGroupOperator: "OR",
          },
        ];
      }
    } else if (action === "add-group") {
      const rule = table.rules[Number(ruleIndex)];

      if (rule && table.inputs.length) {
        rule.conditionGroups ||= [];

        const previousGroup =
          rule.conditionGroups[rule.conditionGroups.length - 1];

        if (previousGroup) {
          previousGroup.nextGroupOperator = "OR";
        }

        rule.conditionGroups.push({
          operator: "AND",
          conditions: {},
          items: [
            {
              id: R.uid("condition"),
              columnId: table.inputs[0].id,
              condition: "*",
              nextOperator: "AND",
            },
          ],
          nextGroupOperator: "OR",
        });
      }
    } else if (action === "remove-group") {
      const rule = table.rules[Number(ruleIndex)];
      const groupIndex = Number(button.dataset.group);

      if (rule?.conditionGroups) {
        rule.conditionGroups.splice(groupIndex, 1);

        if (!rule.conditionGroups.length) {
          rule.conditionGroups = [
            {
              operator: "AND",
              conditions: {},
              items: [
                {
                  id: R.uid("condition"),
                  columnId: table.inputs[0]?.id || "",
                  condition: "*",
                  nextOperator: "AND",
                },
              ],
              nextGroupOperator: "OR",
            },
          ];
        }
      }
    } else if (action === "add-condition") {
      const rule = table.rules[Number(ruleIndex)];
      const group = rule?.conditionGroups?.[Number(button.dataset.group)];

      if (group && table.inputs.length) {
        // Upgrade a legacy group before adding a new condition.
        if (!group.items?.length) {
          group.items = Object.entries(group.conditions || {}).map(
            ([columnId, condition]) => ({
              id: R.uid("condition"),
              columnId,
              condition,
              nextOperator: group.operator || "AND",
            }),
          );
        }

        const previousItem = group.items[group.items.length - 1];

        if (previousItem) {
          previousItem.nextOperator = "AND";
        }

        group.items.push({
          id: R.uid("condition"),
          columnId: table.inputs[0].id,
          condition: "*",
          nextOperator: "AND",
        });

        group.conditions = {};
      }
    } else if (action === "remove-condition") {
      const rule = table.rules[Number(ruleIndex)];
      const group = rule?.conditionGroups?.[Number(button.dataset.group)];
      const conditionIndex = Number(button.dataset.condition);

      if (group) {
        // Upgrade a legacy group before removing a condition.
        if (!group.items?.length) {
          group.items = Object.entries(group.conditions || {}).map(
            ([columnId, condition]) => ({
              id: R.uid("condition"),
              columnId,
              condition,
              nextOperator: group.operator || "AND",
            }),
          );
        }

        group.items.splice(conditionIndex, 1);
        group.conditions = {};
      }
    }

    if (action === "import-csv" || action === "import-excel") {
      const panel = button.closest(".table-editor");
      const fileInput = panel?.querySelector(
        `[data-csv-file="${CSS.escape(id)}"]`,
      );

      if (fileInput) {
        // Remember which file types this button should accept.
        fileInput.dataset.importType =
          action === "import-excel" ? "excel" : "csv";
        fileInput.click();
      }

      return;
    }

    if (action === "export-csv") {
      downloadCsv(table);
      return;
    }

    if (action === "export-excel") {
      if (typeof XLSX === "undefined") {
        alert("Excel library did not load. Please refresh the page.");
        return;
      }

      const rows = [
        ["Table", table.name],
        [
          ...table.inputs.map((c) => `INPUT: ${c.label} [${c.source}]`),
          ...table.outputs.map((c) => `OUTPUT: ${c.label} [${c.source}]`),
        ],
        ...table.rules.map((rule) => [
          ...table.inputs.map((c) => rule.inputs[c.id] ?? "*"),
          ...table.outputs.map((c) => rule.outputs[c.id] ?? ""),
        ]),
      ];

      const worksheet = XLSX.utils.aoa_to_sheet(rows);
      const workbook = XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(workbook, worksheet, "Decision Table");

      const filename = (table.name || "decision-table").replace(
        /[\\/:*?"<>|]/g,
        "_",
      );

      XLSX.writeFile(workbook, `${filename}.xlsx`);
      return;
    }

    if (action === "priority-up" || action === "priority-down") {
      const rule = table.rules[Number(ruleIndex)];

      if (rule) {
        const current = Number.isInteger(rule.priority) ? rule.priority : 0;

        rule.priority = Math.max(
          0,
          current + (action === "priority-up" ? 1 : -1),
        );
      }

      R.markTableDirty(id);
      R.renderTableEditor(id);
      return;
    }

    if (action === "add-column") {
      const isInput = kind === "inputs";
      const label = isInput
        ? "New input"
        : `New output ${table.outputs.length + 1}`;

      const column = {
        id: R.uid(isInput ? "in" : "out"),
        label,
        source: isInput ? "person.value" : outputPathFor(label, table.outputs),
        bindingSource: isInput ? "Custom" : "Generated",
      };

      table[kind].push(column);

      table.rules.forEach((rule) => {
        rule[kind][column.id] = isInput ? "*" : "";
      });
    } else if (action === "remove-column") {
      table[kind] = table[kind].filter((c) => c.id !== col);
      table.rules.forEach((rule) => delete rule[kind][col]);
    } else if (action === "add-rule") {
      table.rules.push({
        priority: 0,
        inputs: Object.fromEntries(table.inputs.map((c) => [c.id, "*"])),
        outputs: Object.fromEntries(table.outputs.map((c) => [c.id, ""])),
      });
    } else if (action === "remove-rule") {
      table.rules.splice(Number(ruleIndex), 1);
    }
    R.markTableDirty(id);
    R.renderTableEditor(id);
  });
})();
