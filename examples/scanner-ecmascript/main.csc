// I.2.A: programa CraftScript nativo que ejercita el scanner ECMAScript
// experimental del propio compilador. No ejecuta el texto que analiza.
declare struct TokenECMA {
  type: string;
  raw: string;
  lexeme: string;
}

declare module "craftscript" {
  fn scanSource(source: string, filePath: string, profile: string): TokenECMA[];
}

import { scanSource } from "craftscript";

const tokens = scanSource("const café = 0x2A; café === 4_2; 9007199254740993n", "demo.ts", "compatible");

for (const token in tokens) {
  if (token.type != "EOF") {
    print(token.type + ": " + token.raw);
  }
}
