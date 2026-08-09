"use client";

import type { CSSProperties } from "react";

export type JsonSchema = {
  type?: string;
  description?: string;
  enum?: string[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
};

const labelStyle: CSSProperties = {
  fontSize: "0.8rem",
  fontWeight: 500,
  marginBottom: 2,
  display: "flex",
  alignItems: "baseline",
  gap: 4,
};

const inputStyle: CSSProperties = {
  width: "100%",
  padding: "4px 8px",
  fontSize: "0.85rem",
  borderRadius: 4,
  border: "1px solid var(--border)",
  background: "var(--bg, transparent)",
  color: "var(--foreground)",
};

export function SchemaField({
  name,
  schema,
  required,
  value,
  onChange,
}: {
  name: string;
  schema: JsonSchema;
  required: boolean;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={labelStyle}>
        <span>{name}</span>
        {required && <span style={{ color: "var(--warning)" }}>*</span>}
        {schema.type && (
          <span className="muted" style={{ fontSize: "0.72rem" }}>
            {schema.type}
          </span>
        )}
      </label>
      {schema.description && (
        <p className="muted" style={{ fontSize: "0.72rem", marginBottom: 4, marginTop: 0 }}>
          {schema.description}
        </p>
      )}
      <FieldInput schema={schema} value={value} onChange={onChange} />
    </div>
  );
}

function FieldInput({
  schema,
  value,
  onChange,
}: {
  schema: JsonSchema;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  if (schema.type === "array") {
    return <ArrayInput schema={schema} value={value} onChange={onChange} />;
  }
  if (schema.type === "boolean") {
    const v = typeof value === "boolean" ? value : "";
    return (
      <select
        style={inputStyle}
        value={v === "" ? "" : v ? "true" : "false"}
        onChange={(e) =>
          onChange(e.target.value === "" ? "" : e.target.value === "true")
        }
      >
        <option value="">— unset —</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  if (schema.enum) {
    const v = typeof value === "string" ? value : "";
    return (
      <select
        style={inputStyle}
        value={v}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">— select —</option>
        {schema.enum.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    );
  }
  if (schema.type === "integer" || schema.type === "number") {
    const v = typeof value === "number" ? String(value) : (value as string) ?? "";
    return (
      <input
        type="number"
        style={inputStyle}
        value={v}
        onChange={(e) =>
          onChange(e.target.value === "" ? "" : Number(e.target.value))
        }
      />
    );
  }
  // default: string
  const v = typeof value === "string" ? value : "";
  return (
    <input
      type="text"
      style={inputStyle}
      value={v}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function ArrayInput({
  schema,
  value,
  onChange,
}: {
  schema: JsonSchema;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const items = Array.isArray(value) ? value : [];
  const itemSchema = schema.items;
  const isObjectItem = itemSchema?.type === "object";

  const update = (i: number, v: unknown) => {
    const next = [...items];
    next[i] = v;
    onChange(next);
  };
  const remove = (i: number) => {
    onChange(items.filter((_, idx) => idx !== i));
  };
  const add = () => {
    onChange([...items, isObjectItem ? {} : ""]);
  };

  return (
    <div>
      {items.map((item, i) => (
        <div
          key={i}
          style={{
            display: "flex",
            gap: 6,
            alignItems: "flex-start",
            marginBottom: 6,
          }}
        >
          <div style={{ flex: 1 }}>
            {isObjectItem && itemSchema ? (
              <ObjectFields schema={itemSchema} value={item} onChange={(v) => update(i, v)} />
            ) : (
              itemSchema && (
                <FieldInput schema={itemSchema} value={item} onChange={(v) => update(i, v)} />
              )
            )}
          </div>
          <button
            type="button"
            onClick={() => remove(i)}
            style={{ fontSize: "0.75rem", padding: "4px 8px", flexShrink: 0 }}
          >
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={add} style={{ fontSize: "0.75rem" }}>
        + Add item
      </button>
    </div>
  );
}

export function ObjectFields({
  schema,
  value,
  onChange,
}: {
  schema: JsonSchema;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const obj =
    typeof value === "object" && value != null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const props = Object.entries(schema.properties ?? {});
  const requiredSet = new Set(schema.required ?? []);

  if (props.length === 0) {
    return <p className="muted" style={{ fontSize: "0.75rem" }}>No properties.</p>;
  }

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        padding: "8px 10px",
      }}
    >
      {props.map(([name, propSchema]) => (
        <SchemaField
          key={name}
          name={name}
          schema={propSchema}
          required={requiredSet.has(name)}
          value={obj[name]}
          onChange={(v) => onChange({ ...obj, [name]: v })}
        />
      ))}
    </div>
  );
}

// Clean up empty values before sending to the server. Empty strings,
// empty arrays, and empty objects are stripped so the tool sees the
// same minimal args the agent would send (only explicitly-filled fields).
export function cleanArgs(v: unknown): unknown {
  if (v == null) return undefined;
  if (typeof v === "string") return v === "" ? undefined : v;
  if (Array.isArray(v)) {
    const cleaned = v.map(cleanArgs).filter((x) => x !== undefined);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof v === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const c = cleanArgs(val);
      if (c !== undefined) cleaned[k] = c;
    }
    return Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }
  return v;
}
