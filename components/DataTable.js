'use client';

// Renders an agent's "data used" rows as a compact label/value table.
export default function DataTable({ rows = [], limit }) {
  const shown = limit ? rows.slice(0, limit) : rows;
  if (!shown.length) return null;
  return (
    <dl className="data-table">
      {shown.map((r, i) => (
        <div key={i} className="data-row">
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
