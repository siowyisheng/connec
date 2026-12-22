import type { ComponentChildren } from "preact";

const Icon = ({ children }: { children: ComponentChildren }) => (
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);

export const WriteIcon = () => <Icon><path d="M5 6.5V5h14v1.5M12 5v14M9.5 19h5" /></Icon>;
export const BlankIcon = () => <Icon><path d="M3 17c4-1 7 .8 10 0s5-.4 8 0" /><path d="M3 9h7" opacity=".4" /></Icon>;
export const DrawIcon = () => <Icon><path d="M4 16c2-9 6-11 7-8s-4 9-1 9 4-6 6-6-.5 5 4 4" /></Icon>;
export const EraseIcon = () => <Icon><path d="m8.5 19-4-4a1.5 1.5 0 0 1 0-2L13 4.5a1.5 1.500 0 0 1 2 0l4.500 4.5a1.5 1.500 0 0 1 0 2l-8 8zM9 8.500l6.500 6.500M8.500 19H20" /></Icon>;
export const UndoIcon = () => <Icon><path d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3" /></Icon>;
export const RedoIcon = () => <Icon><path d="m16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3" /></Icon>;
export const SwapIcon = () => <Icon><path d="M4 8h14l-3.500-3.500M20 16H6l3.500 3.500" /></Icon>;
export const LinkIcon = () => <Icon><path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1" /></Icon>;

export const ShapeIcon = ({ shape }: { shape: "short" | "long" | "stack" | "box" }) => (
  <Icon>
    <path
      d={{
        short: "M7 14h10",
        long: "M2 14h20",
        stack: "M3 6h18M3 12h18M3 18h18",
        box: "M4 5h16v14H4z",
      }[shape]}
    />
  </Icon>
);
