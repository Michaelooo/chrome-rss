import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

export interface ContextMenuItem {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  variant?: 'default' | 'destructive';
  disabled?: boolean;
  dividerBefore?: boolean;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  children: React.ReactNode;
  className?: string;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  items,
  children,
  className,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const menuRef = useRef<HTMLDivElement>(null);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setPosition({ x: e.clientX, y: e.clientY });
    setIsOpen(true);
  };

  const closeMenu = useCallback(() => setIsOpen(false), []);

  const handleItemClick = (item: ContextMenuItem) => {
    if (!item.disabled) {
      setIsOpen(false);
      item.onClick();
    }
  };

  useLayoutEffect(() => {
    if (!isOpen || !menuRef.current) return;

    const menu = menuRef.current;
    const rect = menu.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const EDGE_PADDING = 8;

    let x = position.x;
    let y = position.y;

    if (x + rect.width > viewportWidth - EDGE_PADDING) {
      x = viewportWidth - rect.width - EDGE_PADDING;
    }
    if (y + rect.height > viewportHeight - EDGE_PADDING) {
      y = viewportHeight - rect.height - EDGE_PADDING;
    }

    x = Math.max(EDGE_PADDING, x);
    y = Math.max(EDGE_PADDING, y);

    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  }, [isOpen, position]);

  useEffect(() => {
    if (!isOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('scroll', closeMenu, true);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('scroll', closeMenu, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeMenu]);

  return (
    <>
      <div onContextMenu={handleContextMenu} className={className}>
        {children}
      </div>

      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="fixed z-50 min-w-[176px] rounded-xl border border-hairline-strong bg-surface-elevated p-1 shadow-xl"
            style={{ left: position.x, top: position.y }}
          >
            {items.map((item, index) => (
              <React.Fragment key={`${item.label}-${index}`}>
                {item.dividerBefore && <div className="my-1 border-t border-hairline" />}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleItemClick(item)}
                  disabled={item.disabled}
                  className={cn(
                    'w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors text-left',
                    'disabled:opacity-45 disabled:cursor-not-allowed',
                    item.variant === 'destructive'
                      ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'
                      : 'text-ink-primary hover:bg-surface-hover'
                  )}
                >
                  {item.icon && <span className="flex-shrink-0 opacity-80">{item.icon}</span>}
                  <span className="truncate">{item.label}</span>
                </button>
              </React.Fragment>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};
