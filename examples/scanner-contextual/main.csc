// I.2.B: el programa nativo consume el scanner contextual experimental.
// Los textos se tokenizan; no se ejecutan como JavaScript o TypeScript.
declare struct TokenECMA {
  type: string;
  raw: string;
}

declare struct ScannerECMA {
  fn next(goal: string): TokenECMA;
}

declare module "craftscript" {
  fn createContextualScanner(source: string, filePath: string): ScannerECMA;
}

import { createContextualScanner } from "craftscript";

fn mostrar(token: TokenECMA): void {
  print(token.type + ": " + token.raw);
}

const regex = createContextualScanner("/a[b/]c/gi / 2", "demo.ts");
mostrar(regex.next("regexp"));
mostrar(regex.next("normal"));
mostrar(regex.next("normal"));

const template = createContextualScanner("`Hola ${nombre} / ${edad}!`", "demo.ts");
mostrar(template.next("normal"));
mostrar(template.next("normal"));
mostrar(template.next("template-tail"));
mostrar(template.next("normal"));
mostrar(template.next("template-tail"));

const types = createContextualScanner(">>=x", "demo.ts");
mostrar(types.next("type-close"));
mostrar(types.next("type-close"));
mostrar(types.next("normal"));
mostrar(types.next("normal"));
