import { useEffect, useRef, type ReactNode } from "react";

/** O título de uma página da loja. Recebe o foco ao abrir: o cartão que a pessoa clicou não está mais na tela. */
export function PageTitle({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return <h1 ref={ref} tabIndex={-1} className="text-xl font-semibold outline-none">{children}</h1>;
}
