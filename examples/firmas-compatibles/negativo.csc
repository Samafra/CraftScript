function incorrecta(n: number): number {
  return "texto";
}
incorrecta("texto");
incorrecta();
declare const C: abstract new(n: number) => { id: number };
new C(42);
