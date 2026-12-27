// The few icons the screens need, so no icon library is added.

function Icon({ path, className = "size-5" }: { path: string; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d={path} />
    </svg>
  );
}

const CART = "M3 4h2l2.4 11h10.2L20 7H6.2M9 20h.01M17 20h.01";

export const CartIcon = ({ className }: { className?: string }) => (
  <Icon path={CART} className={className} />
);
export const CloseIcon = () => <Icon path="M6 6l12 12M18 6L6 18" />;
export const SendIcon = () => <Icon path="M12 19V5M5 12l7-7 7 7" />;
export const MicIcon = () => (
  <Icon path="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
);
export const SpeakerIcon = ({ on }: { on: boolean }) => (
  <Icon path={`M4 9v6h4l5 4V5L8 9H4z${on ? "M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12" : "M16 9l5 6M21 9l-5 6"}`} />
);
