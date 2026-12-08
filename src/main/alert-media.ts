import fs from "node:fs";
import type { Readable } from "node:stream";

export interface AlertMediaStat {
  size: number;
  isFile: boolean;
}

export interface AlertMediaRange {
  start: number;
  end: number;
}

/**
 * Reads a saved alert or chat-sound path.
 * The path stored in settings is passed through unchanged.
 */
export interface AlertMedia {
  exists(filePath: string): boolean;
  stat(filePath: string): AlertMediaStat | null;
  stream(filePath: string, range?: AlertMediaRange): Readable;
  read(filePath: string): Promise<Buffer>;
}

/** Desktop resolver. The file is on this computer. */
export function localAlertMedia(): AlertMedia {
  return {
    exists(filePath) {
      return fs.existsSync(filePath);
    },
    stat(filePath) {
      try {
        const stat = fs.statSync(filePath);
        return { size: stat.size, isFile: stat.isFile() };
      } catch {
        return null;
      }
    },
    stream(filePath, range) {
      return range ? fs.createReadStream(filePath, { start: range.start, end: range.end }) : fs.createReadStream(filePath);
    },
    read(filePath) {
      return fs.promises.readFile(filePath);
    },
  };
}
