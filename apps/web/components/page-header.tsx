import Link from "next/link";

/** The top bar of the pages that are not the chat. */
export function PageHeader({ title }: { title: string }) {
  return (
    <header className="flex items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <Link className="button" href="/">
        Back to chat
      </Link>
    </header>
  );
}
