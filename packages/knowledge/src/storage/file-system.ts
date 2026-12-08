// Storage em arquivo (STORAGE_PROVIDER=fake, só com NODE_ENV=test): o CI não tem MinIO, e no e2e a API e o
// worker são processos separados que precisam enxergar o mesmo arquivo. Os dois usam a mesma pasta.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { StorageUnavailableError, type DocumentStorage } from "./storage.js";

export class FileSystemDocumentStorage implements DocumentStorage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** Caminho da chave dentro da pasta; recusa chave absoluta ou que saia dela. */
  private pathOf(key: string): string {
    const path = resolve(this.root, key);
    const inside = relative(this.root, path);
    if (key.startsWith("/") || inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
      throw new Error("Chave de storage inválida.");
    }
    return path;
  }

  async put(key: string, body: Uint8Array, _contentType: string): Promise<void> {
    const path = this.pathOf(key);
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    } catch {
      throw new StorageUnavailableError("put");
    }
  }

  async get(key: string): Promise<Uint8Array> {
    const path = this.pathOf(key);
    try {
      return new Uint8Array(await readFile(path));
    } catch {
      throw new StorageUnavailableError("get");
    }
  }
}
