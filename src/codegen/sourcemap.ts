export interface RawSourceMap {
  version: 3;
  file: string;
  sourceRoot: string;
  sources: string[];
  sourcesContent: string[];
  names: string[];
  mappings: string;
}

interface MappingEntry {
  genLine: number;
  genCol: number;
  origLine: number;
  origCol: number;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeVLQ(value: number): string {
  let vlq = value < 0 ? ((-value) << 1) + 1 : value << 1;
  let encoded = '';

  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) {
      digit |= 32;
    }
    encoded += BASE64_CHARS[digit];
  } while (vlq > 0);

  return encoded;
}

export class SourceMapGenerator {
  private entries: MappingEntry[] = [];

  public addMapping(genLine: number, genCol: number, origLine: number, origCol: number): void {
    if (genLine < 0 || genCol < 0 || origLine < 0 || origCol < 0) return;

    const last = this.entries[this.entries.length - 1];
    if (last && last.genLine === genLine && last.genCol === genCol) {
      return;
    }

    this.entries.push({ genLine, genCol, origLine, origCol });
  }

  public toJSON(file: string, sourceFile: string, sourceContent: string): RawSourceMap {
    return {
      version: 3,
      file,
      sourceRoot: '',
      sources: [sourceFile],
      sourcesContent: [sourceContent],
      names: [],
      mappings: this.encodeMappings(),
    };
  }

  private encodeMappings(): string {
    if (this.entries.length === 0) return '';

    const lines: string[] = [];
    let currentGenLine = 0;
    let prevOrigLine = 0;
    let prevOrigCol = 0;
    let currentLineSegments: string[] = [];
    let prevGenCol = 0;

    for (const entry of this.entries) {
      while (currentGenLine < entry.genLine) {
        lines.push(currentLineSegments.join(','));
        currentLineSegments = [];
        prevGenCol = 0;
        currentGenLine++;
      }

      const segment =
        encodeVLQ(entry.genCol - prevGenCol) +
        encodeVLQ(0) + // source index siempre es 0 (un archivo .csc por .js)
        encodeVLQ(entry.origLine - prevOrigLine) +
        encodeVLQ(entry.origCol - prevOrigCol);

      currentLineSegments.push(segment);
      prevGenCol = entry.genCol;
      prevOrigLine = entry.origLine;
      prevOrigCol = entry.origCol;
    }

    lines.push(currentLineSegments.join(','));
    return lines.join(';');
  }
}