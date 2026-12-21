import { describe, expect, it } from "bun:test";

import { compileRegexes, decodeSmsPayload } from "@/domain/format";

import type { CorpusFormat } from "./corpus";
import type { CompiledCorpus } from "./recognize";
import { INITIALIZING_MESSAGE } from "./render";
import { respond } from "./respond";

const DEMO_SMS = "Pokupka 1000 RUB. Karta *1234. Dostupno 5000 RUB";
const SBER_URL =
  "https://github.com/zenmoney/sms-formats/blob/abc/src/sberbank/formats/12.txt";

const formats: CorpusFormat[] = [
  {
    source: { kind: "main" },
    bank: "sberbank",
    formatId: "12",
    regex: "^Pokupka \\d+ RUB\\. Karta \\*\\d+\\. Dostupno \\d+ RUB$",
    fileUrl: SBER_URL,
  },
];

const corpus: CompiledCorpus = {
  formats,
  compiled: compileRegexes(formats.map((format) => format.regex)),
};

describe("respond", () => {
  it("recognizes normalized text but links the original extracted SMS", () => {
    const sms = " \r\nPokupka 1000 RUB.\r\nKarta *1234. Dostupno 5000 RUB\n ";
    const response = respond({ kind: "sms", sms }, corpus);
    expect(response).toContain(`href="${SBER_URL}"`);
    const payload = response.match(/#add-sms=([A-Za-z0-9_-]*)/)?.[1];
    expect(decodeSmsPayload(payload ?? "invalid!")).toBe(sms);
  });

  it("returns null for a silent intent", () => {
    expect(respond({ kind: "silent" }, corpus)).toBeNull();
  });

  it("returns the hint text verbatim for a hint intent", () => {
    expect(respond({ kind: "hint", text: "do this" }, corpus)).toBe("do this");
  });

  it("recognizes an sms intent and renders the formats linked to their files", () => {
    const response = respond({ kind: "sms", sms: DEMO_SMS }, corpus);
    expect(response).toContain(
      `main:\n- <a href="${SBER_URL}">sberbank/12</a> (`,
    );
    const payload = response.match(/#add-sms=([A-Za-z0-9_-]*)/)?.[1];
    expect(decodeSmsPayload(payload ?? "invalid!")).toBe(DEMO_SMS);
  });

  it("renders the no-match message for an unrecognized sms", () => {
    expect(respond({ kind: "sms", sms: "Random unmatched text" }, corpus)).toBe(
      "Ни один формат не распознаёт этот SMS — ни на main, ни в 0 открытых PR. Похоже, нужен новый формат.",
    );
  });

  it("answers the cold-start stub for an sms intent when the corpus is not ready", () => {
    expect(respond({ kind: "sms", sms: DEMO_SMS }, null)).toBe(
      INITIALIZING_MESSAGE,
    );
  });

  it("answers a hint during cold start — only recognition needs the corpus", () => {
    expect(respond({ kind: "hint", text: "do this" }, null)).toBe("do this");
  });
});
