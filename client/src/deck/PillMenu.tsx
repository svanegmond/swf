import { useRef, useState } from "react";
import { Floating, MenuList } from "../model/floating.tsx";

/** `label` is the menu entry; `chip` is what the pill shows once the option is chosen (default: the label). */
type PillOption = { value: string; label: string; chip?: string };

/**
 * One filter pill that opens a menu of options and shows the chosen one: the Deck views' shared control (Cron seat,
 * last run and sort). `groupAttr` and `itemAttr` name the data attributes tests and agents find it by.
 * `pressed` marks a pill that narrows the list; picking the chosen option again calls `onPick(null)` unless `required`.
 */
export function PillMenu({
  title,
  options,
  value,
  onPick,
  groupAttr,
  itemAttr,
  required = false,
  pressed = value !== null,
}: {
  title: string;
  options: readonly PillOption[];
  value: string | null;
  onPick: (value: string | null) => void;
  groupAttr: string;
  itemAttr: string;
  required?: boolean;
  pressed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const picked = options.find((option) => option.value === value);
  const close = () => setOpen(false);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="toggle-pill"
        {...{ [`data-${groupAttr}`]: title }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={pressed}
        onClick={() => setOpen(!open)}
      >
        {picked ? (picked.chip ?? picked.label) : `${title}:`} ▾
      </button>
      {open && anchor.current ? (
        <Floating anchor={anchor.current} placement="below" onClose={close} className="chip-menu" label={title}>
          <MenuList label={title}>
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={picked === option}
                className="menu-item"
                {...{ [`data-${itemAttr}`]: option.value }}
                onClick={() => {
                  onPick(picked === option && !required ? null : option.value);
                  close();
                }}
              >
                <span className="grow">{option.label}</span>
              </button>
            ))}
          </MenuList>
        </Floating>
      ) : null}
    </>
  );
}
