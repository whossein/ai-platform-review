import { writeDatabaseDocument } from "./postgres-store.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";

/** Serializes the entire read-modify-write operation within one store instance.
 * Readers retain the last committed snapshot while a draft is being written.
 */
export class AtomicJson<State> {
  private loading?: Promise<void>;
  private tail = Promise.resolve();

  constructor(
    private readonly load: () => Promise<void>,
    private readonly snapshot: () => State,
    private readonly publish: (state: State) => void,
    private readonly file: () => string,
    private readonly serialize: (state: State) => unknown,
  ) {}

  ready(): Promise<void> {
    return (this.loading ??= this.load().catch((error) => {
      delete this.loading;
      throw error;
    }));
  }

  update<T>(change: (draft: State, save: () => void) => Promise<T>): Promise<T> {
    const pending = this.tail.then(async () => {
      await this.ready();
      const draft = this.snapshot();
      let dirty = false;
      const result = await change(draft, () => {
        dirty = true;
      });
      if (!dirty) return result;

      const file = this.file();
      const raw = JSON.stringify(this.serialize(draft));
      if (await writeDatabaseDocument(file, raw)) {
        this.publish(draft);
        return result;
      }
      const tmp = file + ".tmp." + randomUUID();
      try {
        await fs.writeFile(tmp, raw, {
          flag: "wx",
          mode: 0o600,
        });
        await fs.rename(tmp, file);
      } catch (error) {
        await fs.unlink(tmp).catch(() => undefined);
        throw error;
      }
      this.publish(draft);
      return result;
    });
    this.tail = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }
}
