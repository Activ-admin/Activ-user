import { useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import './AdminDropdown.css';

export function AdminDropdown({label, options, value, onChange, required, display = text => text}: {
  required?: boolean;
  label: string;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  display?: (value: string) => string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);

  function toggle() {
    setActive(Math.max(0, options.indexOf(value)));
    setOpen(!open);
  }

  function choose(option: string) {
    onChange(option);
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="admin-dropdown">
      <label htmlFor={id}>{label}</label>
      <button type="button" id={id} className="input-control"
        ref={trigger} role="combobox" aria-required={required} aria-expanded={open} aria-controls={id + '-list'}
        aria-activedescendant={open ? id + '-' + active : undefined}
        onClick={() => {trigger.current?.focus(); toggle();}} onBlur={() => setOpen(false)}
        onKeyDown={event => {
          const key = event.key;
          if (key === 'ArrowDown' || key === 'ArrowUp') {
            event.preventDefault();
            if (!open) toggle();
            else setActive(i => (i + (key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
          } else if (open && (key === 'Enter' || key === ' ')) {
            event.preventDefault();
            choose(options[active]);
          } else if (open && key === 'Escape') {
            event.preventDefault();
            setOpen(false);
          }
          else if (open && (key === 'Home' || key === 'End')) {
            event.preventDefault();
            setActive(key === 'Home' ? 0 : options.length - 1);
          }
        }}>
        {display(value)} <ChevronDown size={17} aria-hidden="true" />
      </button>
      <div role="listbox" id={id + '-list'} aria-label={label} hidden={!open}>
        {options.map((option, i) => (
          <div key={option} role="option" id={id + '-' + i}
            aria-selected={value === option} data-active={i === active}
            onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(i)}
            onClick={() => choose(option)}>
            {display(option)} {value === option && <Check size={16} aria-hidden="true" />}
          </div>
        ))}
      </div>
    </div>
  );
}

