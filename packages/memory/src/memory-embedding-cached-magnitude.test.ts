import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  DEFAULT_EMBEDDING_WEIGHT,
  memoryEmbeddingComponent,
  type MemoryEmbeddingSearchOptions,
} from "./embedding.js";
import { searchMemoryRecords } from "./stores/memory.js";
import type { MemoryQuery, MemoryRecord, MemoryRetrievalPolicy } from "./types.js";

/**
 * `memoryEmbeddingComponent` takes each vector's sum of squares once per search options object and
 * reuses it for later calls with that same object, instead of re-accumulating it inside every cosine.
 * These tests pin the result to the formula it replaced, bit for bit (`toBe` is `Object.is`), on the
 * first call with an options object and again on later calls with the SAME options object, since only
 * those read a stored sum. A new options object starts from the vectors' current contents, which the
 * overwrite tests pin, directly and through `searchMemoryRecords`.
 */

/** The cosine `memoryEmbeddingComponent` used before the cache, copied verbatim as the reference. */
function referenceCosine(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  if (!Number.isFinite(sim)) {
    return 0;
  }
  return sim;
}

interface Component {
  readonly cosine: number;
  readonly weighted: number;
}

/** The component as it was computed before the cache. */
function referenceComponent(id: string, options: MemoryEmbeddingSearchOptions): Component {
  const recordEmbedding = options.recordEmbeddings.get(id);
  if (recordEmbedding === undefined) {
    return { cosine: 0, weighted: 0 };
  }
  const cosine = Math.max(0, referenceCosine(options.queryEmbedding, recordEmbedding));
  const weight = options.weight ?? DEFAULT_EMBEDDING_WEIGHT;
  return { cosine, weighted: cosine * weight };
}

/** Seeded PRNG (mulberry32) so a failure reproduces exactly. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 1831565813) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A random vector whose coordinates span many orders of magnitude, so accumulation order shows up in
 * the low bits. About one in eight is all zeros and one in sixteen is all negative zeros.
 */
function randomVector(random: () => number, dimensions: number): number[] {
  const roll = random();
  if (roll < 0.125) {
    return new Array<number>(dimensions).fill(0);
  }
  if (roll < 0.1875) {
    return new Array<number>(dimensions).fill(-0);
  }
  return Array.from({ length: dimensions }, () => {
    const mantissa = random() - 0.5;
    const scale = 10 ** (random() * 12 - 6);
    return mantissa * scale;
  });
}

function singleRecord(queryEmbedding: number[], record: number[]): MemoryEmbeddingSearchOptions {
  return { queryEmbedding, recordEmbeddings: new Map([["r", record]]) };
}

function expectSameComponent(id: string, options: MemoryEmbeddingSearchOptions): void {
  const expected = referenceComponent(id, options);
  const actual = memoryEmbeddingComponent(id, options);
  expect(actual.cosine).toBe(expected.cosine);
  expect(actual.weighted).toBe(expected.weighted);
}

const NOW = "2026-01-01T00:00:00.000Z";

const POLICY: MemoryRetrievalPolicy = {
  strategy: "off",
  includeDiagnostics: true,
  rankResolution: false,
};

const STORE_QUERY: MemoryQuery = {
  text: "zephyr observatory",
  retrieval: POLICY,
  limit: 10,
  now: NOW,
  scopes: ["workspace"],
  workspaceId: "w",
  sessionId: "s",
};

function storeRecord(id: string, content: string): MemoryRecord {
  return {
    id,
    content,
    importance: 0,
    scope: "workspace",
    workspaceId: "w",
    sessionId: "s",
    tags: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const STORE_CONTENTS = [
  "Calendar ready.",
  "Dinner at seven.",
  "Train timetable.",
  "Harbour lights.",
  "Garden fence.",
  "Morning tea.",
];

const STORE_RECORDS = STORE_CONTENTS.map((content, index) => storeRecord(`s${index}`, content));

function storeSearch(embedding: MemoryEmbeddingSearchOptions): string {
  return JSON.stringify(searchMemoryRecords(STORE_RECORDS, STORE_QUERY, embedding));
}

describe("memoryEmbeddingComponent with per-search magnitudes", () => {
  it("returns the old formula's values bit for bit, on new and reused options objects", () => {
    const random = seeded(2780);
    for (const dimensions of [1, 2, 3, 8, 64, 768]) {
      for (let search = 0; search < 6; search += 1) {
        const recordEmbeddings = new Map<string, number[]>();
        for (let i = 0; i < 40; i += 1) {
          recordEmbeddings.set(`r${i}`, randomVector(random, dimensions));
        }
        const queryEmbedding = randomVector(random, dimensions);
        const unweighted: MemoryEmbeddingSearchOptions = { queryEmbedding, recordEmbeddings };
        for (const weight of [undefined, 60, 180, 0.37]) {
          const options = weight === undefined ? unweighted : { ...unweighted, weight };
          // Pass 0 fills this options object's sums; passes 1 and 2 read them back.
          for (let pass = 0; pass < 3; pass += 1) {
            for (const id of recordEmbeddings.keys()) {
              expectSameComponent(id, options);
            }
            expectSameComponent("missing", options);
          }
        }
        // The exported helper keeps no cache and still computes the reference value.
        for (const vector of recordEmbeddings.values()) {
          const expected = referenceCosine(queryEmbedding, vector);
          expect(cosineSimilarity(queryEmbedding, vector)).toBe(expected);
        }
      }
    }
  });

  it("matches the old formula on degenerate, non-finite, extreme and sparse vectors", () => {
    const holey = new Array<number>(3);
    holey[0] = 1;
    holey[2] = 3;
    const shared = [0.6, -0.8, 0.25];
    const cases: ReadonlyArray<readonly [string, number[], number[]]> = [
      ["zero query", [0, 0, 0], [1, 2, 3]],
      ["zero record", [1, 2, 3], [0, 0, 0]],
      ["both zero", [0, 0], [0, 0]],
      ["negative zero", [-0, -0], [1, 1]],
      ["empty", [], []],
      ["empty query", [], [1]],
      ["length mismatch", [1, 2], [1, 2, 3]],
      ["opposite (clamped to 0)", [1, 2, 3], [-1, -2, -3]],
      ["orthogonal", [1, 0], [0, 1]],
      ["NaN coordinate", [1, Number.NaN], [1, 1]],
      ["Infinity coordinate", [Number.POSITIVE_INFINITY, 1], [1, 1]],
      ["overflowing magnitude", [1e200, 1e200], [1e200, -1e199]],
      ["underflowing magnitude", [1e-200, 1e-200], [1e-200, 1e-200]],
      ["sparse hole", holey, [3, 2, 1]],
      ["same array on both sides", shared, shared],
      ["parallel", [1, 0, 0], [2, 0, 0]],
    ];
    for (const [label, queryEmbedding, recordVector] of cases) {
      const options = singleRecord(queryEmbedding, recordVector);
      for (let pass = 0; pass < 2; pass += 1) {
        const expected = referenceComponent("r", options);
        const actual = memoryEmbeddingComponent("r", options);
        expect(actual.cosine, label).toBe(expected.cosine);
        expect(actual.weighted, label).toBe(expected.weighted);
      }
    }
  });

  it("gives the same score when one vector is reused across searches and query lengths", () => {
    const random = seeded(3655);
    const record = randomVector(random, 16);
    const queries = [
      randomVector(random, 16),
      randomVector(random, 16),
      randomVector(random, 4),
      [],
      record,
    ];
    for (let pass = 0; pass < 2; pass += 1) {
      for (const queryEmbedding of queries) {
        expectSameComponent("r", singleRecord(queryEmbedding, record));
      }
    }
  });

  it("re-reads a vector overwritten in place when the options object is new", () => {
    const queryEmbedding = [0.25, -1.5, 3, 0.75];
    const record = [2, 0.5, -0.125, 4];
    expectSameComponent("r", singleRecord(queryEmbedding, record));
    record.splice(0, record.length, 10, -1, 0.5, 7);
    expectSameComponent("r", singleRecord(queryEmbedding, record));
    queryEmbedding.splice(0, queryEmbedding.length, -3, 0.5, 2, 0.001);
    expectSameComponent("r", singleRecord(queryEmbedding, record));
  });

  it("store search: a vector overwritten in place is scored from its new contents", () => {
    const random = seeded(4127);
    const positive = (): number[] => Array.from({ length: 8 }, () => 0.1 + random());
    const queryEmbedding = positive();
    const target = positive();
    const recordEmbeddings = new Map<string, number[]>();
    for (const record of STORE_RECORDS) {
      recordEmbeddings.set(record.id, record.id === "s0" ? target : positive());
    }
    const before = storeSearch({ queryEmbedding, recordEmbeddings });
    for (let i = 0; i < target.length; i += 1) {
      target[i] = 0.3 + 3 * random();
    }
    const after = storeSearch({ queryEmbedding, recordEmbeddings });
    // The same contents in new arrays and a new options object: nothing can be carried over.
    const copies = new Map<string, number[]>();
    for (const [id, vector] of recordEmbeddings) {
      copies.set(id, [...vector]);
    }
    const fresh = storeSearch({ queryEmbedding: [...queryEmbedding], recordEmbeddings: copies });
    expect(after).toBe(fresh);
    expect(after).not.toBe(before);
  });
});
