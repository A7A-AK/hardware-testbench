import React, { useMemo, useState } from "react";
import { CATALOG_LIST } from "../catalog/parts";
import type { PartCategory, PartType } from "../types/circuit";

interface CatalogRailProps {
  disabled: boolean;
  onAddPart: (type: PartType) => void;
}

const GROUPS: Array<{ id: PartCategory; label: string }> = [
  { id: "boards", label: "Boards" },
  { id: "power", label: "Power & Prototyping" },
  { id: "outputs", label: "Outputs, Motors & Drivers" },
  { id: "inputs", label: "Inputs & Sensors" },
];

export const CatalogRail: React.FC<CatalogRailProps> = ({ disabled, onAddPart }) => {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CATALOG_LIST;
    return CATALOG_LIST.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.shortName.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <aside className="catalog-rail">
      <div className="catalog-search">
        <input
          className="input"
          type="search"
          placeholder={`Filter ${CATALOG_LIST.length} parts...`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="catalog-scroll">
        {GROUPS.map((group) => {
          const items = filtered.filter((c) => c.category === group.id);
          if (items.length === 0) return null;
          return (
            <div key={group.id}>
              <div className="catalog-group-title">{group.label}</div>
              {items.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  className="catalog-item"
                  disabled={disabled}
                  onClick={() => onAddPart(item.type)}
                >
                  <span className="catalog-item-name">{item.name}</span>
                  <span className="catalog-item-desc">{item.description}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
};
