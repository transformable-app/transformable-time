import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import type { KimaiCatalogItem } from '../core/types';

const searchable = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function KimaiProjectPicker({
  repository,
  projects,
  customers,
  value,
  onChange,
}: {
  repository: string;
  projects: KimaiCatalogItem[];
  customers: KimaiCatalogItem[];
  value?: number;
  onChange: (project: number) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const customerNames = new Map(customers.map((c) => [c.id, c.name]));
  const customer = (p: KimaiCatalogItem) => customerNames.get(p.parent ?? 0) ?? 'Customer';
  const selected = projects.find((p) => p.id === value);
  const terms = searchable(query).split(' ').filter(Boolean);
  const matches = projects.filter((p) => {
    const name = searchable(`${customer(p)} ${p.name}`);
    return terms.every((term) => name.includes(term));
  });
  const options = [
    ...(!terms.length ? [{ id: 0, name: 'Not mapped', parent: undefined }] : []),
    ...matches,
  ];
  const highlighted = Math.min(active, options.length - 1);
  useEffect(() => {
    if (open) document.getElementById(`${id}-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, highlighted, id]);
  const show = () => {
    setQuery('');
    setActive(0);
    setOpen(true);
  };
  const choose = (project: number) => {
    if (project !== (value || 0)) onChange(project);
    setOpen(false);
    setQuery('');
  };
  return (
    <div
      className="kimai-project-field"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <label htmlFor={id}>Kimai project</label>
      <div className="kimai-project-input">
        <Search size={15} aria-hidden="true" />
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-label={`Kimai project for ${repository}`}
          aria-expanded={open}
          aria-controls={`${id}-options`}
          aria-autocomplete="list"
          aria-activedescendant={open && options[highlighted] ? `${id}-${highlighted}` : undefined}
          autoComplete="off"
          placeholder="Search projects or customers…"
          value={open ? query : selected ? `${customer(selected)} / ${selected.name}` : ''}
          onFocus={show}
          onClick={() => {
            if (!open) show();
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!open) show();
              else
                setActive(
                  Math.max(
                    0,
                    Math.min(
                      options.length - 1,
                      highlighted + (event.key === 'ArrowDown' ? 1 : -1),
                    ),
                  ),
                );
            } else if (event.key === 'Enter' && open) {
              event.preventDefault();
              if (options[highlighted]) choose(options[highlighted].id);
            }
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Show Kimai projects for ${repository}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (open) setOpen(false);
            else {
              input.current?.focus();
              show();
            }
          }}
        >
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="kimai-project-menu">
          <div className="kimai-project-count" role="status">
            {matches.length} {matches.length === 1 ? 'project' : 'projects'}
            {selected && <span>Selected: {selected.name}</span>}
          </div>
          <ul id={`${id}-options`} role="listbox" aria-label={`Kimai projects for ${repository}`}>
            {options.map((p, index) => (
              <li
                id={`${id}-${index}`}
                key={p.id}
                role="option"
                aria-selected={p.id === (value || 0)}
                className={index === highlighted ? 'is-active' : ''}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(p.id)}
              >
                <strong>{p.name}</strong>
                {!!p.id && <small>{customer(p)}</small>}
              </li>
            ))}
          </ul>
          {!options.length && (
            <p className="kimai-project-empty">
              No matching projects. Try another project or customer name.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
