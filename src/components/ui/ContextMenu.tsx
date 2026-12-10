import React, { useState, useRef, useEffect, useCallback } from 'react';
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

    if (menuRef.current) {
      const menu = menuRef.current;
      const rect = menu.getBoundingClientRect();
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;

      let x = position.x;
      let y = position.y;

      if (x + rect.width > viewportWidth - 8) {
        x = Math.max(8, viewportWidth - rect.width - 8);
      }
      if (y + rect.height > viewportHeight - 8) {
        y = Math.max(8, viewportHeight - rect.height - 8);
      }

      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    }

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('scroll', closeMenu, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, position, closeMenu]);

  return (
    <>
      <div onContextMenu={handleContextMenu} className={className}>
        {children}
      </div>

      {isOpen && (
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
        </div>
      )}
    </>
  );
};
