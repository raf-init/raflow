using System.Text.Json;
using Raflow.Web.Models;

namespace Raflow.Web.Services;

public sealed class SchemaValidator
{
    public List<string> Validate(JsonElement input, DataSchema schema)
    {
        var errors = new List<string>();

        ValidateFields(input, schema.Fields, "", errors);

        return errors;
    }

    private void ValidateFields(
        JsonElement data,
        List<SchemaField> fields,
        string parentPath,
        List<string> errors)
    {
        if (data.ValueKind != JsonValueKind.Object)
        {
            errors.Add(
                $"{FormatPath(parentPath)} must be an object."
            );

            return;
        }

        foreach (var field in fields)
        {
            var path = string.IsNullOrEmpty(parentPath)
                ? field.Name
                : $"{parentPath}.{field.Name}";

            if (!data.TryGetProperty(field.Name, out var value))
            {
                if (field.Required)
                    errors.Add($"Required field '{path}' is missing.");

                continue;
            }

            ValidateField(value, field, path, errors);
        }
    }


    private void ValidateField(
        JsonElement value,
        SchemaField field,
        string path,
        List<string> errors)
    {
        switch (field.Type)
        {
            case "String":
                if (value.ValueKind != JsonValueKind.String)
                    AddTypeError(path, "String", value, errors);
                break;

            case "Number":
                if (value.ValueKind != JsonValueKind.Number)
                    AddTypeError(path, "Number", value, errors);
                break;

            case "Integer":
                if (value.ValueKind != JsonValueKind.Number ||
                    !value.TryGetInt64(out _))
                    AddTypeError(path, "Integer", value, errors);
                break;

            case "Boolean":
                if (value.ValueKind != JsonValueKind.True &&
                    value.ValueKind != JsonValueKind.False)
                    AddTypeError(path, "Boolean", value, errors);
                break;

            case "Object":
                if (value.ValueKind != JsonValueKind.Object)
                {
                    AddTypeError(path, "Object", value, errors);
                    break;
                }

                ValidateFields(
                    value,
                    field.Properties ?? [],
                    path,
                    errors
                );
                break;

            case "Array":
                if (value.ValueKind != JsonValueKind.Array)
                {
                    AddTypeError(path, "Array", value, errors);
                    break;
                }

                ValidateArray(value, field, path, errors);
                break;
        }
    }


    private void ValidateArray(
        JsonElement array,
        SchemaField field,
        string path,
        List<string> errors)
    {
        var itemType = field.ItemType ?? "String";
        var index = 0;

        foreach (var item in array.EnumerateArray())
        {
            var itemPath = $"{path}[{index}]";

            var itemField = new SchemaField
            {
                Name = itemPath,
                Type = itemType,
                Properties = field.Properties ?? []
            };

            ValidateField(item, itemField, itemPath, errors);

            index++;
        }
    }

    private string FormatPath(string path)
    {
        return string.IsNullOrEmpty(path) ? "Input" : path;
    }


    private string GetActualType(JsonElement value)
    {
        return value.ValueKind switch
        {
            JsonValueKind.String => "String",
            JsonValueKind.Number =>
                value.TryGetInt64(out _) ? "Integer" : "Number",
            JsonValueKind.True or JsonValueKind.False => "Boolean",
            JsonValueKind.Object => "Object",
            JsonValueKind.Array => "Array",
            JsonValueKind.Null => "Null",
            _ => value.ValueKind.ToString()
        };
    }

    private void AddTypeError(
        string path,
        string expectedType,
        JsonElement actualValue,
        List<string> errors)
    {
        errors.Add(
            $"'{path}': Expected {expectedType}, but received {GetActualType(actualValue)}."
        );
    }

}
