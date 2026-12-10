using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Raflow.Web.Models;

namespace Raflow.Web.Services;

public sealed class RuleEvaluationException(string message)
    : Exception(message);

public sealed class RuleStore
{
    private readonly object gate = new();
    private readonly string tablesPath, graphPath;
    private readonly string inputSchemaPath, outputSchemaPath;
    private readonly JsonSerializerOptions json = new() { WriteIndented = true };
    private readonly ExpressionEngine _expressions;
    private Dictionary<string, DecisionTable> tables;
    private FlowGraph graph;
    private DataSchema inputSchema = new();
    private DataSchema outputSchema = new();
    private List<WorkflowVariable> variables = [];
    private List<WorkflowConstant> constants = [];

    public RuleStore(IWebHostEnvironment env, ExpressionEngine expressions)
    {
        _expressions = expressions;
        var dir = Path.Combine(env.ContentRootPath, "App_Data");
        Directory.CreateDirectory(dir);
        tablesPath = Path.Combine(dir, "tables.json");
        graphPath = Path.Combine(dir, "graph.json");
        inputSchemaPath = Path.Combine(dir, "input-schema.json");
        outputSchemaPath = Path.Combine(dir, "output-schema.json");

        inputSchema = Read(inputSchemaPath, new DataSchema());
        outputSchema = Read(outputSchemaPath, new DataSchema());
        tables = Read(tablesPath, new Dictionary<string, DecisionTable>());
        graph = Read(graphPath, DefaultGraph());
        if (graph.Nodes is null || graph.Nodes.Count == 0) graph = DefaultGraph();

        // Migrate the previous single-table JSON file if it exists.
        if (tables.Count == 0)
        {
            var oldPath = Path.Combine(dir, "rules.json");
            var old = ReadLegacy(oldPath);
            var seed = old ?? DefaultTable();
            seed.Id = "decision";
            tables[seed.Id] = seed;
            Write(tablesPath, tables);
        }

        foreach (var node in graph.Nodes.Where(n => n.Type == "decision"))
        {
            node.TableId ??= node.Id;
            if (!tables.ContainsKey(node.TableId))
                tables[node.TableId] = BlankTable(node.TableId, node.Title);
        }
        Write(tablesPath, tables);
        Write(graphPath, graph);
    }

    private T Read<T>(string path, T fallback)
    {
        try { return File.Exists(path) ? JsonSerializer.Deserialize<T>(File.ReadAllText(path), json) ?? fallback : fallback; }
        catch { return fallback; }
    }

    private DecisionTable? ReadLegacy(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            using var doc = JsonDocument.Parse(File.ReadAllText(path));
            var root = doc.RootElement;
            var t = DefaultTable();
            if (root.TryGetProperty("name", out var name)) t.Name = name.GetString() ?? t.Name;
            if (root.TryGetProperty("rules", out var rules) && rules.ValueKind == JsonValueKind.Array)
            {
                t.Rules.Clear();
                foreach (var old in rules.EnumerateArray())
                {
                    var rule = new DecisionRule();
                    rule.Inputs[t.Inputs[0].Id] = GetString(old, "annualIncome", "*");
                    rule.Inputs[t.Inputs[1].Id] = GetString(old, "creditScore", "*");
                    rule.Inputs[t.Inputs[2].Id] = GetString(old, "employment", "*");
                    rule.Outputs[t.Outputs[0].Id] = GetString(old, "cardType", "Standard");
                    rule.Outputs[t.Outputs[1].Id] = GetString(old, "creditLimit", "5000");
                    rule.Outputs[t.Outputs[2].Id] = GetString(old, "annualFee", "0");
                    t.Rules.Add(rule);
                }
            }
            return t;
        }
        catch { return null; }
    }

    private static string GetString(JsonElement obj, string key, string fallback) =>
        obj.TryGetProperty(key, out var value) ? (value.ValueKind == JsonValueKind.String ? value.GetString() : value.ToString()) ?? fallback : fallback;

    private void Write<T>(string path, T value)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            throw new InvalidOperationException(
                $"RuleStore received a null or empty file path. Value type: {typeof(T).Name}"
            );
        }

        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(value, json));
        File.Move(tmp, path, true);
    }

    private static T Clone<T>(T value) => JsonSerializer.Deserialize<T>(JsonSerializer.Serialize(value))!;

    public DecisionTable GetTable(string? id = null)
    {
        lock (gate)
        {
            id = string.IsNullOrWhiteSpace(id) ? "decision" : id;
            if (!tables.TryGetValue(id, out var table))
            {
                table = BlankTable(id, "Decision table");
                tables[id] = table;
                Write(tablesPath, tables);
            }
            return Clone(table);
        }
    }

    public DecisionTable SaveTable(DecisionTable value)
    {
        lock (gate)
        {
            if (string.IsNullOrWhiteSpace(value.Id)) value.Id = "decision";
            value.Inputs ??= [];
            value.Outputs ??= [];
            value.Rules ??= [];
            tables[value.Id] = Clone(value);
            Write(tablesPath, tables);
            return Clone(value);
        }
    }


    public FlowGraph GetGraph() { lock (gate) return Clone(graph); }

    public FlowGraph SaveGraph(FlowGraph value)
    {
        lock (gate)
        {
            value.Nodes ??= [];
            value.Connections ??= [];
            foreach (var node in value.Nodes.Where(n => n.Type == "decision"))
            {
                node.TableId ??= node.Id;
                if (!tables.ContainsKey(node.TableId))
                    tables[node.TableId] = BlankTable(node.TableId, node.Title);
            }
            graph = Clone(value);
            Write(tablesPath, tables);
            Write(graphPath, graph);
            return Clone(graph);
        }
    }


    public object Evaluate(EvaluateRequest request)
    {
        var table = GetTable(request.TableId);

        var input = request.Input.ValueKind == JsonValueKind.Object
            ? request.Input
            : JsonDocument.Parse("{}").RootElement;

        var result = EvaluateTable(table, input);

        return new
        {
            matched = result.Matched,
            ruleNumber = result.RuleNumbers.Count == 1
                ? result.RuleNumbers[0]
                : (int?)null,
            ruleNumbers = result.RuleNumbers,
            output = result.Output
        };
    }


    private sealed record TableEvaluation(
        bool Matched,
        List<int> RuleNumbers,
        object Output);

    private static Dictionary<string, object?> BuildRuleOutput(
        DecisionTable table,
        DecisionRule rule)
    {
        var output = new Dictionary<string, object?>();

        foreach (var col in table.Outputs)
        {
            SetPath(
                output,
                col.Source,
                ParseOutput(rule.Outputs.GetValueOrDefault(col.Id, "")));
        }

        return output;
    }

    private static TableEvaluation EvaluateTable(
        DecisionTable table,
        JsonElement input)
    {
        var matches = new List<(int Number, DecisionRule Rule)>();

        for (var i = 0; i < table.Rules.Count; i++)
        {
            var rule = table.Rules[i];

            if (RuleMatches(table, rule, input))
            {
                matches.Add((i + 1, rule));
            }
        }

        var policy = (table.HitPolicy ?? "FIRST").Trim().ToUpperInvariant();

        if (policy == "COLLECT")
        {
            var outputs = matches
                .Select(match => BuildRuleOutput(table, match.Rule))
                .ToList();

            return new TableEvaluation(
                matches.Count > 0,
                matches.Select(match => match.Number).ToList(),
                outputs);
        }

        if (matches.Count == 0)
        {
            return new TableEvaluation(
                false,
                [],
                new Dictionary<string, object?>());
        }

        switch (policy)
        {
            case "FIRST":
                break;

            case "UNIQUE":
                if (matches.Count > 1)
                {
                    throw new RuleEvaluationException(
                        $"Decision table '{table.Name}' is ambiguous. " +
                        $"Rules {string.Join(", ", matches.Select(m => m.Number))} matched, but UNIQUE allows only one.");
                }
                break;

            case "PRIORITY":
                var highestPriority = matches.Max(m => m.Rule.Priority);

                var highestMatches = matches
                    .Where(m => m.Rule.Priority == highestPriority)
                    .ToList();

                if (highestMatches.Count > 1)
                {
                    throw new RuleEvaluationException(
                        $"Decision table '{table.Name}' has an ambiguous priority. " +
                        $"Rules {string.Join(", ", highestMatches.Select(m => m.Number))} " +
                        $"share the highest priority ({highestPriority}).");
                }

                matches = highestMatches;
                break;

            default:
                throw new RuleEvaluationException(
                    $"Unknown hit policy '{policy}' in decision table '{table.Name}'.");
        }

        var selected = matches[0];

        return new TableEvaluation(
            true,
            [selected.Number],
            BuildRuleOutput(table, selected.Rule));
    }


    private static bool RuleMatches(
        DecisionTable table,
        DecisionRule rule,
        JsonElement input)
    {
        // Backward compatibility: old rules use implicit AND.
        if (rule.ConditionGroups is not { Count: > 0 })
        {
            return table.Inputs.All(col =>
                Matches(
                    GetPath(input, col.Source),
                    rule.Inputs.GetValueOrDefault(col.Id, "*")));
        }

        var groupResults = new List<bool>();

        foreach (var group in rule.ConditionGroups)
        {
            // Legacy group: use the old dictionary structure.
            if (group.Items is not { Count: > 0 })
            {
                var legacyConditions = table.Inputs
                    .Where(col => group.Conditions.ContainsKey(col.Id))
                    .Select(col => Matches(
                        GetPath(input, col.Source),
                        group.Conditions[col.Id]))
                    .ToList();

                groupResults.Add(
                    legacyConditions.Count > 0 &&
                    (group.Operator.Equals(
                        "OR", StringComparison.OrdinalIgnoreCase)
                        ? legacyConditions.Any(x => x)
                        : legacyConditions.All(x => x)));

                continue;
            }

            // New group: evaluate individual condition rows.
            var conditionResults = group.Items.Select(item =>
            {
                var column = table.Inputs.FirstOrDefault(
                    col => col.Id == item.ColumnId);

                if (column is null)
                {
                    throw new RuleEvaluationException(
                        $"Condition references unknown input column '{item.ColumnId}'.");
                }

                return Matches(
                    GetPath(input, column.Source),
                    item.Condition);
            }).ToList();

            // AND has higher precedence than OR.
            var groupResult = false;
            var andChain = conditionResults[0];

            for (var i = 0; i < conditionResults.Count - 1; i++)
            {
                var connector = group.Items[i].NextOperator;

                if (connector.Equals(
                    "AND", StringComparison.OrdinalIgnoreCase))
                {
                    andChain = andChain && conditionResults[i + 1];
                }
                else if (connector.Equals(
                    "OR", StringComparison.OrdinalIgnoreCase))
                {
                    groupResult = groupResult || andChain;
                    andChain = conditionResults[i + 1];
                }
                else
                {
                    throw new RuleEvaluationException(
                        $"Unknown condition operator '{connector}'.");
                }
            }

            groupResults.Add(groupResult || andChain);
        }

        // Combine groups using each group's NextGroupOperator.
        // AND has higher precedence than OR.
        var result = false;
        var currentChain = groupResults[0];

        for (var i = 0; i < groupResults.Count - 1; i++)
        {
            var connector = rule.ConditionGroups[i].NextGroupOperator;

            if (connector.Equals(
                "AND", StringComparison.OrdinalIgnoreCase))
            {
                currentChain = currentChain && groupResults[i + 1];
            }
            else if (connector.Equals(
                "OR", StringComparison.OrdinalIgnoreCase))
            {
                result = result || currentChain;
                currentChain = groupResults[i + 1];
            }
            else
            {
                throw new RuleEvaluationException(
                    $"Unknown group operator '{connector}'.");
            }
        }

        return result || currentChain;
    }

    // Execute the decision nodes in the saved flow, following connections from Request.
    // Each table receives the accumulated context, including outputs from earlier tables.
    // Existing editor evaluation still works using its current working copy.
    public object EvaluateFlow(FlowEvaluateRequest request)
    {
        return EvaluateFlow(ExportWorkspace(), request);
    }

    // New overload: evaluates an independent workflow snapshot.
    public object EvaluateFlow(
        WorkspaceSnapshot snapshot,
        FlowEvaluateRequest request)
    {
        var flow = snapshot.Graph ?? new FlowGraph();

        var workflowTables = snapshot.Tables
            ?? new Dictionary<string, DecisionTable>();

        var context = JsonNode.Parse(request.Input.GetRawText()) as JsonObject
            ?? new JsonObject();

        var constantsContext = new JsonObject();

        foreach (var constant in snapshot.Constants ?? [])
        {
            if (string.IsNullOrWhiteSpace(constant.Name) ||
                constant.Value.ValueKind == JsonValueKind.Undefined)
                continue;

            constantsContext[constant.Name] =
                JsonSerializer.SerializeToNode(constant.Value);
        }

        var nodes = flow.Nodes.ToDictionary(
            n => n.Id,
            StringComparer.Ordinal);

        var outgoing = flow.Connections
            .GroupBy(c => c.From)
            .ToDictionary(
                g => g.Key,
                g => g.Select(c => c.To).ToList(),
                StringComparer.Ordinal);


        var incoming = flow.Connections
            .GroupBy(c => c.To)
            .ToDictionary(
                g => g.Key,
                g => g.Select(c => c.From).ToList(),
                StringComparer.Ordinal);

        var visited = new HashSet<string>(StringComparer.Ordinal);
        var steps = new List<object>();
        var allMatched = true;
        JsonObject? finalResponse = null;

        var starts = flow.Nodes
            .Where(n => n.Type == "request")
            .Select(n => n.Id)
            .ToList();

        if (starts.Count == 0)
        {
            var destinations = flow.Connections
                .Select(c => c.To)
                .ToHashSet(StringComparer.Ordinal);

            starts = flow.Nodes
                .Where(n => !destinations.Contains(n.Id))
                .Select(n => n.Id)
                .ToList();
        }


        void Visit(string nodeId)
        {
            if (!nodes.TryGetValue(nodeId, out var node) ||
                visited.Contains(nodeId))
                return;

            // A Merge node must wait until all its incoming nodes
            // have completed execution.
            if (node.Type == "merge" &&
                incoming.TryGetValue(nodeId, out var previousNodes) &&
                previousNodes.Any(previousId => !visited.Contains(previousId)))
            {
                return;
            }

            visited.Add(nodeId);


            Console.WriteLine($"Executing node: {node.Id} ({node.Type})");

            if (node.Type == "decision")
            {
                var tableId = string.IsNullOrWhiteSpace(node.TableId)
                    ? node.Id
                    : node.TableId;

                // IMPORTANT: Read from this workflow's snapshot,
                // never from the shared RuleStore tables.
                if (!workflowTables.TryGetValue(tableId, out var table))
                {
                    table = BlankTable(tableId, node.Title);
                }


                using var inputDoc = JsonDocument.Parse(context.ToJsonString());

                var result = EvaluateTable(table, inputDoc.RootElement);

                Console.WriteLine($"Decision matched: {result.Matched}");
                Console.WriteLine($"Decision table input columns: {JsonSerializer.Serialize(table.Inputs)}");

                var matched = result.Matched;

                var ruleNumber = result.RuleNumbers.Count == 1
                    ? result.RuleNumbers[0]
                    : (int?)null;


                var outputNode = JsonSerializer.SerializeToNode(result.Output);
                Console.WriteLine($"Decision output: {outputNode}");
                Console.WriteLine($"Context before merge: {context}");

                if (string.Equals(
                    table.HitPolicy,
                    "COLLECT",
                    StringComparison.OrdinalIgnoreCase))
                {
                    // Keep collected outputs together under this decision node's ID.
                    context[node.Id] = outputNode?.DeepClone();
                }
                else
                {
                    // Keep an independent copy under this decision node's ID.
                    var outputObject = outputNode as JsonObject ?? new JsonObject();

                    context[node.Id] = outputObject.DeepClone();

                    // Preserve existing shared-context behavior.
                    MergeObject(context, outputObject);

                    Console.WriteLine($"Decision output stored under '{node.Id}': {context[node.Id]}");
                    Console.WriteLine($"Context after merge: {context}");
                }

                allMatched &= matched;

                steps.Add(new
                {
                    nodeId = node.Id,
                    tableId,
                    tableName = table.Name,
                    hitPolicy = table.HitPolicy,
                    matched,
                    ruleNumber,
                    ruleNumbers = result.RuleNumbers,
                    output = outputNode?.DeepClone()
                });

            }

            if (node.Type == "expression")
            {
                Console.WriteLine($"Expression assignments: {node.Expressions?.Count ?? 0}");

                foreach (var expression in node.Expressions ?? [])
                {
                    Console.WriteLine($"Output: {expression.Output}");
                    Console.WriteLine($"Formula: {expression.Formula}");
                }

                var expressionOutputs = new JsonObject();

                foreach (var expression in node.Expressions ?? [])
                {
                    if (string.IsNullOrWhiteSpace(expression.Output) ||
                        string.IsNullOrWhiteSpace(expression.Formula))
                        continue;

                    var value = _expressions.Evaluate(
                    expression.Formula,
                    context,
                    constantsContext);

                    Console.WriteLine($"Calculated value: {value}");

                    SetPath(expressionOutputs, expression.Output, value);
                }

                MergeObject(context, expressionOutputs);

                steps.Add(new
                {
                    nodeId = node.Id,
                    type = "expression",
                    output = expressionOutputs.DeepClone()
                });
            }


            if (node.Type == "merge")
            {
                Console.WriteLine($"MERGE DEBUG - Context: {context.ToJsonString()}");

                foreach (var mapping in node.MergeMappings ?? [])
                {
                    Console.WriteLine($"MERGE DEBUG - Source: {mapping.Source}");
                    Console.WriteLine($"MERGE DEBUG - Source exists: {GetJsonNodePath(context, mapping.Source, out var found) != null}, Found: {found}");
                }
                var mergeOutput = ExecuteMerge(node, context);

                // Make the Merge result available to downstream nodes.
                MergeObject(context, mergeOutput);

                steps.Add(new
                {
                    nodeId = node.Id,
                    type = "merge",
                    mode = node.MergeMode,
                    output = mergeOutput.DeepClone()
                });

                Console.WriteLine($"Merge output: {mergeOutput}");
                Console.WriteLine($"Context after Merge: {context}");
            }

            if (node.Type == "response")
            {
                finalResponse = BuildResponse(node, context, constantsContext);
                steps.Add(new
                {
                    nodeId = node.Id,
                    type = "response",
                    output = finalResponse.DeepClone()
                });
            }

            if (outgoing.TryGetValue(nodeId, out var nextNodes))
            {
                foreach (var next in nextNodes)
                {
                    Visit(next);
                }
            }
        }

        foreach (var start in starts)
        {
            Visit(start);
        }

        return new
        {
            matched = allMatched,
            steps,
            output = finalResponse ?? context
        };
    }


    private static JsonObject BuildResponse(
        FlowNode node,
        JsonObject context,
        JsonObject constantsContext)
    {
        var response = new JsonObject();

        var outputs = new HashSet<string>(
            StringComparer.OrdinalIgnoreCase);

        foreach (var mapping in node.ResponseMappings ?? [])
        {
            var output = mapping.Output?.Trim() ?? "";
            var source = mapping.Source?.Trim() ?? "";

            if (string.IsNullOrWhiteSpace(output) ||
                string.IsNullOrWhiteSpace(source))
            {
                throw new RuleEvaluationException(
                    "Every response mapping needs an output and source.");
            }

            if (!outputs.Add(output))
            {
                throw new RuleEvaluationException(
                    $"Duplicate response output: {output}");
            }

            // Runtime context takes precedence over constants.
            var value = GetJsonNodePath(context, source, out var found);

            if (!found)
            {
                value = GetJsonNodePath(
                    constantsContext,
                    source,
                    out found);
            }

            if (!found)
            {
                throw new RuleEvaluationException(
                    $"Response mapping source '{source}' was not found.");
            }

            SetJsonPath(response, output, value?.DeepClone());
        }

        return response;
    }

    private static JsonNode? GetJsonNodePath(
        JsonObject root,
        string path,
        out bool found)
    {
        JsonNode? current = root;
        found = true;

        foreach (var segment in path.Split(
            '.',
            StringSplitOptions.RemoveEmptyEntries))
        {
            if (current is not JsonObject obj ||
                !obj.TryGetPropertyValue(segment, out current))
            {
                found = false;
                return null;
            }
        }

        return current;
    }

    private static void SetJsonPath(
        JsonObject root,
        string path,
        JsonNode? value)
    {
        var parts = path.Split(
            '.',
            StringSplitOptions.RemoveEmptyEntries);

        if (parts.Length == 0)
            throw new RuleEvaluationException(
                "Response output path cannot be empty.");

        var current = root;

        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (current[parts[i]] is not JsonObject child)
            {
                child = new JsonObject();
                current[parts[i]] = child;
            }

            current = child;
        }

        current[parts[^1]] = value;
    }


    private static JsonObject ExecuteMerge(
        FlowNode node,
        JsonObject context)
    {
        var mode = (node.MergeMode ?? "Combine")
            .Trim()
            .ToUpperInvariant();

        var result = new JsonObject();

        var destinations = new HashSet<string>(
            StringComparer.OrdinalIgnoreCase);

        foreach (var mapping in node.MergeMappings ?? [])
        {
            var source = mapping.Source?.Trim() ?? "";
            var destination = mapping.Destination?.Trim() ?? "";

            if (string.IsNullOrWhiteSpace(source) ||
                string.IsNullOrWhiteSpace(destination))
            {
                throw new RuleEvaluationException(
                    "Every Merge mapping needs a source and destination.");
            }

            if (!destinations.Add(destination))
            {
                if (mode != "APPEND")
                {
                    throw new RuleEvaluationException(
                        $"Duplicate Merge destination '{destination}'.");
                }
            }

            var value = GetJsonNodePath(
                context,
                source,
                out var found);

            if (!found)
            {
                throw new RuleEvaluationException(
                    $"Merge source '{source}' was not found.");
            }

            switch (mode)
            {
                case "COMBINE":
                case "GROUP":
                    SetMergePath(
                        result,
                        destination,
                        value?.DeepClone());
                    break;

                case "APPEND":
                    AppendMergeValue(
                        result,
                        destination,
                        value,
                        mapping.ItemPath);
                    break;

                default:
                    throw new RuleEvaluationException(
                        $"Unknown Merge mode '{node.MergeMode}'.");
            }
        }

        return result;
    }


    private static void AppendMergeValue(
    JsonObject result,
    string destination,
    JsonNode? value,
    string itemPath = "")
    {
        if (result[destination] is not JsonArray array)
        {
            array = new JsonArray();
            result[destination] = array;
        }

        var items = value is JsonArray sourceArray
            ? sourceArray.ToList()
            : new List<JsonNode?> { value };

        foreach (var item in items)
        {
            JsonNode? itemValue = item;

            // Extract a nested value from each item when requested.
            if (!string.IsNullOrWhiteSpace(itemPath))
            {
                if (item is not JsonObject itemObject)
                {
                    throw new InvalidOperationException(
                        $"Cannot extract '{itemPath}' because a Merge item is not an object.");
                }

                itemValue = GetJsonNodePath(
                    itemObject,
                    itemPath,
                    out var found);

                if (!found)
                {
                    throw new InvalidOperationException(
                        $"Merge extraction path '{itemPath}' was not found in an item.");
                }
            }

            array.Add(itemValue?.DeepClone());
        }
    }

    private static bool HaveCompatibleStructure(
        JsonNode? first,
        JsonNode? second)
    {
        if (first is JsonObject firstObject &&
            second is JsonObject secondObject)
        {
            var firstKeys = firstObject.Select(p => p.Key)
                .OrderBy(k => k, StringComparer.Ordinal)
                .ToList();

            var secondKeys = secondObject.Select(p => p.Key)
                .OrderBy(k => k, StringComparer.Ordinal)
                .ToList();

            if (!firstKeys.SequenceEqual(
                secondKeys,
                StringComparer.Ordinal))
                return false;

            return firstKeys.All(key =>
                HaveCompatibleStructure(
                    firstObject[key],
                    secondObject[key]));
        }

        if (first is JsonArray firstArray &&
            second is JsonArray secondArray)
        {
            if (firstArray.Count == 0 || secondArray.Count == 0)
                return true;

            return HaveCompatibleStructure(
                firstArray[0],
                secondArray[0]);
        }

        if (first is JsonValue firstValue &&
            second is JsonValue secondValue)
        {
            return GetJsonValueType(firstValue) ==
                   GetJsonValueType(secondValue);
        }

        return first is null && second is null;
    }

    private static string GetJsonValueType(JsonValue value)
    {
        if (value.TryGetValue<string>(out _)) return "String";
        if (value.TryGetValue<bool>(out _)) return "Boolean";
        if (value.TryGetValue<int>(out _) ||
            value.TryGetValue<long>(out _) ||
            value.TryGetValue<decimal>(out _) ||
            value.TryGetValue<double>(out _))
            return "Number";

        return "Unknown";
    }


    private static void SetMergePath(
        JsonObject root,
        string path,
        JsonNode? value)
    {
        var parts = path.Split(
            '.',
            StringSplitOptions.RemoveEmptyEntries);

        if (parts.Length == 0)
        {
            throw new RuleEvaluationException(
                "Merge destination cannot be empty.");
        }

        var current = root;

        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (current[parts[i]] is not JsonObject child)
            {
                if (current.ContainsKey(parts[i]))
                {
                    throw new RuleEvaluationException(
                        $"Merge destination '{path}' conflicts with an existing value.");
                }

                child = new JsonObject();
                current[parts[i]] = child;
            }

            current = child;
        }

        if (current.ContainsKey(parts[^1]))
        {
            throw new RuleEvaluationException(
                $"Merge destination '{path}' already exists.");
        }

        current[parts[^1]] = value?.DeepClone();
    }


    private static void MergeObject(JsonObject target, JsonObject source)
    {
        foreach (var pair in source)
        {
            if (pair.Value is JsonObject sourceChild && target[pair.Key] is JsonObject targetChild)
                MergeObject(targetChild, sourceChild);
            else
                target[pair.Key] = pair.Value?.DeepClone();
        }
    }

    private static JsonElement GetPath(JsonElement root, string path)
    {
        var current = root;
        foreach (var segment in (path ?? "").Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty(segment, out var next))
                return default;
            current = next;
        }
        return current;
    }


    private static bool Matches(JsonElement actual, string? condition)
    {
        var s = (condition ?? "*").Trim();

        if (s is "" or "*")
            return true;

        // Null checks must happen before the missing-value check.
        if (s.Equals("IS NULL", StringComparison.OrdinalIgnoreCase))
            return actual.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null;

        if (s.Equals("IS NOT NULL", StringComparison.OrdinalIgnoreCase))
            return actual.ValueKind is not JsonValueKind.Undefined and not JsonValueKind.Null;

        if (actual.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return false;


        // NOT CONTAINS
        if (s.StartsWith("NOT CONTAINS ", StringComparison.OrdinalIgnoreCase))
            return !ContainsValue(actual, ParseConditionValue(s[13..]));

        // CONTAINS
        if (s.StartsWith("CONTAINS ", StringComparison.OrdinalIgnoreCase))
            return ContainsValue(actual, ParseConditionValue(s[9..]));

        // NOT IN
        if (TryGetListValues(s, "NOT IN", out var excluded))
            return !excluded.Any(value => ValuesEqual(actual, value));

        // IN
        if (TryGetListValues(s, "IN", out var included))
            return included.Any(value => ValuesEqual(actual, value));


        // Existing comparison operators
        var op = new[] { ">=", "<=", "!=", ">", "<", "=" }
            .FirstOrDefault(candidate => s.StartsWith(candidate, StringComparison.Ordinal)) ?? "";

        if (op == "")
            return string.Equals(
                actual.ToString(),
                s.Trim('"', '\''),
                StringComparison.OrdinalIgnoreCase);

        var expected = s[op.Length..].Trim().Trim('"', '\'');

        if (decimal.TryParse(actual.ToString(), NumberStyles.Any,
                CultureInfo.InvariantCulture, out var a) &&
            decimal.TryParse(expected, NumberStyles.Any,
                CultureInfo.InvariantCulture, out var b))
        {
            return op switch
            {
                ">" => a > b,
                ">=" => a >= b,
                "<" => a < b,
                "<=" => a <= b,
                "=" => a == b,
                "!=" => a != b,
                _ => false
            };
        }

        var comparison = string.Compare(
            actual.ToString(),
            expected,
            StringComparison.OrdinalIgnoreCase);

        return op switch
        {
            "=" => comparison == 0,
            "!=" => comparison != 0,
            ">" => comparison > 0,
            ">=" => comparison >= 0,
            "<" => comparison < 0,
            "<=" => comparison <= 0,
            _ => false
        };
    }

    private static bool ContainsValue(JsonElement actual, string expected)
    {
        if (actual.ValueKind == JsonValueKind.String)
        {
            return actual.GetString()?.Contains(
                expected,
                StringComparison.OrdinalIgnoreCase) == true;
        }

        if (actual.ValueKind == JsonValueKind.Array)
        {
            return actual.EnumerateArray()
                .Any(item => ValuesEqual(item, expected));
        }

        return false;
    }

    private static bool ValuesEqual(JsonElement actual, string expected)
    {
        if (decimal.TryParse(actual.ToString(), NumberStyles.Any,
                CultureInfo.InvariantCulture, out var a) &&
            decimal.TryParse(expected, NumberStyles.Any,
                CultureInfo.InvariantCulture, out var b))
        {
            return a == b;
        }

        return string.Equals(
            actual.ToString(),
            expected,
            StringComparison.OrdinalIgnoreCase);
    }

    private static string ParseConditionValue(string value)
    {
        return value.Trim().Trim('"', '\'');
    }

    private static bool TryGetListValues(
        string condition,
        string operation,
        out List<string> values)
    {
        values = [];

        if (!condition.StartsWith(operation, StringComparison.OrdinalIgnoreCase))
            return false;

        var remainder = condition[operation.Length..].Trim();

        if (!remainder.StartsWith('(') || !remainder.EndsWith(')'))
            return false;

        var contents = remainder[1..^1];
        var current = "";
        char quote = '\0';

        foreach (var character in contents)
        {
            if ((character == '"' || character == '\''))
            {
                if (quote == '\0')
                    quote = character;
                else if (quote == character)
                    quote = '\0';

                current += character;
            }
            else if (character == ',' && quote == '\0')
            {
                values.Add(ParseConditionValue(current));
                current = "";
            }
            else
            {
                current += character;
            }
        }

        if (!string.IsNullOrWhiteSpace(current))
            values.Add(ParseConditionValue(current));

        return values.Count > 0;
    }


    private static object? ParseOutput(string? value)
    {
        var s = (value ?? "").Trim();
        if (s.Length == 0) return "";
        if (decimal.TryParse(s, NumberStyles.Any, CultureInfo.InvariantCulture, out var number)) return number;
        if (bool.TryParse(s, out var boolean)) return boolean;
        if (s == "null") return null;
        return s;
    }

    private static void SetPath(Dictionary<string, object?> root, string path, object? value)
    {
        var parts = (path ?? "").Split('.', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return;
        var current = root;
        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (current.GetValueOrDefault(parts[i]) is not Dictionary<string, object?> next)
                current[parts[i]] = next = new Dictionary<string, object?>();
            current = next;
        }
        current[parts[^1]] = value;
    }


    private static void SetPath(JsonObject root, string path, decimal value)
    {
        var parts = (path ?? "").Split('.', StringSplitOptions.RemoveEmptyEntries);

        if (parts.Length == 0)
            return;

        var current = root;

        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (current[parts[i]] is not JsonObject next)
            {
                next = new JsonObject();
                current[parts[i]] = next;
            }

            current = next;
        }

        current[parts[^1]] = JsonValue.Create(value);
    }


    private static DecisionTable BlankTable(string id, string name) => new()
    {
        Id = id,
        Name = name,
        Inputs = [new() { Id = "input-1", Label = "Age", Source = "person.age" }],
        Outputs = [new() { Id = "output-1", Label = "Result", Source = "result.value" }],
        Rules = [new() { Inputs = new() { ["input-1"] = "*" }, Outputs = new() { ["output-1"] = "" } }]
    };

    private static DecisionTable DefaultTable(string id = "decision", string name = "Credit Card Eligibility")
    {
        var income = new TableColumn { Id = "annualIncome", Label = "Annual income", Source = "person.annualIncome" };
        var score = new TableColumn { Id = "creditScore", Label = "Credit score", Source = "person.creditScore" };
        var employment = new TableColumn { Id = "employment", Label = "Employment", Source = "person.employment" };
        var card = new TableColumn { Id = "cardType", Label = "Card type", Source = "eligibility.cardType" };
        var limit = new TableColumn { Id = "creditLimit", Label = "Credit limit", Source = "eligibility.creditLimit" };
        var fee = new TableColumn { Id = "annualFee", Label = "Annual fee", Source = "eligibility.annualFee" };
        var t = new DecisionTable { Id = id, Name = name, Inputs = [income, score, employment], Outputs = [card, limit, fee] };
        var rows = new (string income, string score, string employment, string card, string limit, string fee)[]
        {
            ("> 150000", "> 750", "Employed", "Platinum Elite", "80000", "0"),
            ("> 100000", "> 720", "Employed", "Platinum", "50000", "195"),
            ("> 75000", "> 700", "Employed", "Gold Plus", "40000", "95"),
            ("> 50000", "> 680", "Employed", "Gold", "25000", "75"),
            ("> 30000", "> 650", "Employed", "Silver", "15000", "45"),
            ("> 25000", "> 620", "Employed", "Standard Plus", "10000", "25"),
            ("> 0", "> 580", "Employed", "Standard", "5000", "15")
        };
        foreach (var r in rows)
        {
            t.Rules.Add(new DecisionRule
            {
                Inputs = new() { [income.Id] = r.income, [score.Id] = r.score, [employment.Id] = r.employment },
                Outputs = new() { [card.Id] = r.card, [limit.Id] = r.limit, [fee.Id] = r.fee }
            });
        }
        return t;
    }

    private static FlowGraph DefaultGraph() => new()
    {
        Nodes =
        [
            new() { Id = "request", Type = "request", Title = "Request", X = 50, Y = 170 },
            new() { Id = "decision", Type = "decision", Title = "Credit Card Rules", X = 340, Y = 120, TableId = "decision" },
            new() { Id = "response", Type = "response", Title = "Response", X = 700, Y = 170 }
        ],
        Connections = [new() { Id = "c1", From = "request", To = "decision" }, new() { Id = "c2", From = "decision", To = "response" }]
    };


    public List<WorkflowVariable> GetVariables()
    {
        lock (gate)
        {
            return Clone(variables);
        }
    }

    public List<WorkflowVariable> SaveVariables(
        List<WorkflowVariable> value)
    {
        lock (gate)
        {
            variables = Clone(value ?? []);
            return Clone(variables);
        }
    }

    public List<WorkflowConstant> GetConstants()
    {
        lock (gate)
        {
            return Clone(constants);
        }
    }

    public List<WorkflowConstant> SaveConstants(
        List<WorkflowConstant> value)
    {
        lock (gate)
        {
            constants = Clone(value ?? []);
            return Clone(constants);
        }
    }

    public DataSchema GetInputSchema()
    {
        lock (gate)
        {
            return Clone(inputSchema);
        }
    }

    public DataSchema SaveInputSchema(DataSchema schema)
    {
        lock (gate)
        {
            inputSchema = Clone(schema);
            Write(inputSchemaPath, inputSchema);
            return Clone(inputSchema);
        }
    }

    public DataSchema GetOutputSchema()
    {
        lock (gate)
        {
            return Clone(outputSchema);
        }
    }

    public DataSchema SaveOutputSchema(DataSchema schema)
    {
        lock (gate)
        {
            outputSchema = Clone(schema);
            Write(outputSchemaPath, outputSchema);
            return Clone(outputSchema);
        }
    }

    public WorkspaceSnapshot ExportWorkspace()
    {
        lock (gate)
        {
            var snapshot = new WorkspaceSnapshot
            {
                Graph = Clone(graph),
                InputSchema = Clone(inputSchema),
                OutputSchema = Clone(outputSchema),
                Variables = Clone(variables),
                Constants = Clone(constants)
            };

            foreach (var node in graph.Nodes.Where(n => n.Type == "decision"))
            {
                var id = node.TableId ?? node.Id;

                if (tables.TryGetValue(id, out var table))
                {
                    snapshot.Tables[id] = Clone(table);
                }
            }

            return snapshot;
        }
    }

    public void ImportWorkspace(WorkspaceSnapshot snapshot)
    {
        lock (gate)
        {
            graph = Clone(snapshot.Graph ?? new FlowGraph());

            inputSchema = Clone(snapshot.InputSchema ?? new DataSchema());
            outputSchema = Clone(snapshot.OutputSchema ?? new DataSchema());
            variables = Clone(snapshot.Variables ?? []);
            constants = Clone(snapshot.Constants ?? []);

            Write(inputSchemaPath, inputSchema);
            Write(outputSchemaPath, outputSchema);

            tables = snapshot.Tables?
                .ToDictionary(p => p.Key, p => Clone(p.Value))
                ?? new Dictionary<string, DecisionTable>();

            foreach (var node in graph.Nodes.Where(n => n.Type == "decision"))
            {
                node.TableId ??= node.Id;

                if (!tables.ContainsKey(node.TableId))
                {
                    tables[node.TableId] = BlankTable(
                        node.TableId,
                        node.Title);
                }
            }

            Write(tablesPath, tables);
            Write(graphPath, graph);
        }
    }



    public JsonObject BuildSampleInput(WorkspaceSnapshot snapshot)
    {
        return BuildSampleObject(snapshot.InputSchema?.Fields ?? []);
    }

    private static JsonObject BuildSampleObject(List<SchemaField> fields)
    {
        var result = new JsonObject();

        foreach (var field in fields)
        {
            JsonNode? value = field.Type switch
            {
                "String" => JsonValue.Create(""),
                "Number" => JsonValue.Create(0),
                "Integer" => JsonValue.Create(0),
                "Boolean" => JsonValue.Create(false),
                "Object" => BuildSampleObject(field.Properties ?? []),
                "Array" => new JsonArray(),
                _ => null
            };

            result[field.Name] = value;
        }

        return result;
    }

    private static JsonNode? GetSampleValue(string? condition)
    {
        var value = (condition ?? "*").Trim();

        if (value is "" or "*")
            return null;

        if (value.Equals("IS NULL", StringComparison.OrdinalIgnoreCase))
            return null;

        if (value.Equals("IS NOT NULL", StringComparison.OrdinalIgnoreCase))
            return JsonValue.Create("Sample");

        if (value.StartsWith("NOT CONTAINS ", StringComparison.OrdinalIgnoreCase))
            return JsonValue.Create("Sample");

        if (value.StartsWith("CONTAINS ", StringComparison.OrdinalIgnoreCase))
            return JsonValue.Create(ParseConditionValue(value[9..]));

        if (TryGetListValues(value, "NOT IN", out var excluded))
            return JsonValue.Create("Other");

        if (TryGetListValues(value, "IN", out var included))
            return JsonValue.Create(included[0]);

        var op = new[] { ">=", "<=", "!=", ">", "<", "=" }
            .FirstOrDefault(candidate => value.StartsWith(candidate, StringComparison.Ordinal)) ?? "";

        if (op == "")
            return ParseSampleValue(value);

        var expected = value[op.Length..].Trim().Trim('"', '\'');

        if (decimal.TryParse(
            expected,
            NumberStyles.Any,
            CultureInfo.InvariantCulture,
            out var number))
        {
            var sampleNumber = op switch
            {
                ">" => number + 1,
                ">=" => number,
                "<" => number - 1,
                "<=" => number,
                "!=" => number + 1,
                "=" => number,
                _ => number
            };

            return JsonValue.Create(sampleNumber);
        }

        var sampleText = op switch
        {
            ">" or "!=" => expected + "z",
            "<" => expected.Length > 0 ? expected[..^1] : expected,
            _ => expected
        };

        return JsonValue.Create(sampleText);
    }


    private static JsonNode? ParseSampleValue(string value)
    {
        try
        {
            return JsonNode.Parse(value);
        }
        catch (JsonException)
        {
            return JsonValue.Create(value);
        }
    }

    private static void SetSamplePath(JsonObject root, string path, JsonNode value)
    {
        var parts = path.Split('.', StringSplitOptions.RemoveEmptyEntries);

        if (parts.Length == 0)
            return;

        var current = root;

        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (current[parts[i]] is not JsonObject child)
            {
                child = new JsonObject();
                current[parts[i]] = child;
            }

            current = child;
        }

        current[parts[^1]] = value.DeepClone();
    }

}
