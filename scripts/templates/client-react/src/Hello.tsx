import type { JSX } from "react";

export function Hello({ name }: Readonly<{ name: string }>): JSX.Element {
  return <p>Hello, {name}!</p>;
}
