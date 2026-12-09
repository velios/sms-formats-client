import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { GrammyError } from "grammy";
import { compileRegexes } from "@/domain/format";
import {
  answerGuestMessage,
  answerPrivateMessage,
  type GuestQueryContext,
  type PrivateMessageContext,
} from "./answer";
import type { CorpusFormat } from "./corpus";
import type { CompiledCorpus } from "./recognize";
import { DIRECT_USAGE_HINT, INITIALIZING_MESSAGE } from "./render";

const DEMO_SMS = "Pokupka 1000 RUB. Karta *1234. Dostupno 5000 RUB";
const SBER_URL =
  "https://github.com/zenmoney/sms-formats/blob/abc/src/sberbank/formats/12.txt";
const RECOGNIZED = `main:\n- <a href="${SBER_URL}">sberbank/12</a> (<a href="https://sms.zentable.ru/repo/zenmoney/sms-formats/main?file=src%2Fsberbank%2Fformats%2F12.txt#add-sms=UG9rdXBrYSAxMDAwIFJVQi4gS2FydGEgKjEyMzQuIERvc3R1cG5vIDUwMDAgUlVC">zensms</a>)`;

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

afterEach(() => {
  mock.restore();
});

// A reply to an SMS plus "@zenmoneysms_bot /sms" — the canonical guest call that
// triggers recognition (ADR-0006: recognition requires the /sms token).
const guestMessage = {
  text: "@zenmoneysms_bot /sms",
  entities: [{ type: "mention", offset: 0, length: 16 }],
  reply_to_message: { text: DEMO_SMS },
};

// The exact rejection Telegram raises once a guest query has expired. The
// pipeline swallows *any* throw, so the precise type doesn't matter — but
// mirroring the real error keeps the regression honest about what it guards.
class ExpiredQueryError extends Error {
  readonly error_code = 400;
  constructor() {
    super(
      "Call to 'answerGuestQuery' failed! (400: Bad Request: query is too old and response timeout expired or query ID is invalid)"
    );
  }
}

class TooManyRequestsError extends Error {
  readonly error_code = 429;
  constructor() {
    super("Call to 'sendMessage' failed! (429: Too Many Requests)");
  }
}

function guestMessageText(
  answerGuestQuery: ReturnType<typeof mock>,
  callIndex = 0
): string {
  const result = answerGuestQuery.mock.calls[callIndex]?.[0] as {
    input_message_content: { message_text: string };
  };
  return result.input_message_content.message_text;
}

function entitiesTooLongError(method: string): GrammyError {
  return new GrammyError(
    `Call to '${method}' failed!`,
    {
      ok: false,
      error_code: 400,
      description: "Bad Request: ENTITIES_TOO_LONG",
    },
    method,
    {}
  );
}

describe("answerGuestMessage", () => {
  it("reports the original SMS and successful shortened retry as one incident", async () => {
    const error = entitiesTooLongError("answerGuestQuery");
    const answerGuestQuery = mock()
      .mockRejectedValueOnce(error)
      .mockResolvedValue({});
    const onDeliveryError = mock().mockResolvedValue(undefined);
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerGuestMessage({ guestMessage, answerGuestQuery }, corpus, {
      dryRun: false,
      onDeliveryError,
    });

    expect(onDeliveryError).toHaveBeenCalledTimes(1);
    expect(onDeliveryError.mock.calls[0]?.[0]).toMatchObject({
      id: expect.any(String),
      occurredAt: expect.any(String),
      method: "answerGuestQuery",
      sms: DEMO_SMS,
      error,
      retry: "sent",
      responseBytes: Buffer.byteLength(RECOGNIZED),
      corpusSize: 1,
    });
  });

  it("reports both delivery errors when the shortened response also fails", async () => {
    const error = entitiesTooLongError("answerGuestQuery");
    const retryError = new ExpiredQueryError();
    const answerGuestQuery = mock()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(retryError);
    const onDeliveryError = mock().mockResolvedValue(undefined);
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerGuestMessage({ guestMessage, answerGuestQuery }, corpus, {
      dryRun: false,
      onDeliveryError,
    });

    expect(onDeliveryError).toHaveBeenCalledTimes(1);
    expect(onDeliveryError.mock.calls[0]?.[0]).toMatchObject({
      error,
      retryError,
      retry: "failed",
    });
  });

  it("retries without zensms links after ENTITIES_TOO_LONG, preserving sources and GitHub links", async () => {
    const prUrl =
      "https://github.com/zenmoney/sms-formats/blob/def/src/other/formats/2.txt";
    const mixedFormats: CorpusFormat[] = [
      ...formats,
      {
        ...formats[0]!,
        source: { kind: "pr", number: 45, title: "Fix <&>" },
        bank: "other",
        formatId: "2",
        fileUrl: prUrl,
      },
    ];
    const mixedCorpus: CompiledCorpus = {
      formats: mixedFormats,
      compiled: compileRegexes(mixedFormats.map((format) => format.regex)),
    };
    const answerGuestQuery = mock()
      .mockRejectedValueOnce(entitiesTooLongError("answerGuestQuery"))
      .mockResolvedValue({});
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerGuestMessage({ guestMessage, answerGuestQuery }, mixedCorpus, {
      dryRun: false,
    });

    expect(answerGuestQuery).toHaveBeenCalledTimes(2);
    expect(
      guestMessageText(answerGuestQuery).match(/>zensms<\/a>/g)
    ).toHaveLength(2);
    expect(guestMessageText(answerGuestQuery, 1)).toBe(
      `main:\n- <a href="${SBER_URL}">sberbank/12</a>\nPR #45 «Fix &lt;&amp;&gt;»\n- <a href="${prUrl}">other/2</a>`
    );
    expect(answerGuestQuery.mock.calls[1]?.[0]).toMatchObject({
      input_message_content: {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      },
    });
  });

  it("acknowledges and logs a failed shortened retry without a third attempt", async () => {
    const answerGuestQuery = mock().mockRejectedValue(
      entitiesTooLongError("answerGuestQuery")
    );
    const errWrite = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );

    await expect(
      answerGuestMessage({ guestMessage, answerGuestQuery }, corpus, {
        dryRun: false,
      })
    ).resolves.toBeUndefined();

    expect(answerGuestQuery).toHaveBeenCalledTimes(2);
    expect(errWrite).toHaveBeenCalledWith(
      expect.stringContaining("answerGuestQuery shortened reply failed")
    );
  });

  it("does not retry ENTITIES_TOO_LONG when the response has no zensms links", async () => {
    const answerGuestQuery = mock().mockRejectedValue(
      entitiesTooLongError("answerGuestQuery")
    );
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerGuestMessage({ guestMessage, answerGuestQuery }, null, {
      dryRun: false,
    });

    expect(answerGuestQuery).toHaveBeenCalledTimes(1);
  });

  it("does not retry another Telegram 400 error", async () => {
    const answerGuestQuery = mock().mockRejectedValue(
      new GrammyError(
        "Call to 'answerGuestQuery' failed!",
        {
          ok: false,
          error_code: 400,
          description: "Bad Request: can't parse entities",
        },
        "answerGuestQuery",
        {}
      )
    );
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerGuestMessage({ guestMessage, answerGuestQuery }, corpus, {
      dryRun: false,
    });

    expect(answerGuestQuery).toHaveBeenCalledTimes(1);
  });

  it("answers the recognized format via answerGuestQuery on the happy path", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = { guestMessage, answerGuestQuery };

    await answerGuestMessage(ctx, corpus, { dryRun: false });

    expect(answerGuestQuery).toHaveBeenCalledTimes(1);
    expect(guestMessageText(answerGuestQuery)).toBe(RECOGNIZED);
  });

  it("sends an HTML-safe usage hint for /sms without a message", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = {
      guestMessage: {
        text: "@zenmoneysms_bot /sms",
        entities: [{ type: "mention", offset: 0, length: 16 }],
      },
      answerGuestQuery,
    };

    await answerGuestMessage(ctx, corpus, { dryRun: false });

    expect(guestMessageText(answerGuestQuery)).toContain("&lt;текст SMS&gt;");
    expect(guestMessageText(answerGuestQuery)).not.toContain("<");
    expect(answerGuestQuery.mock.calls[0]?.[0]).toMatchObject({
      input_message_content: { parse_mode: "HTML" },
    });
  });

  it("prefers the quoted fragment of the replied-to message", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = {
      guestMessage: {
        text: "@zenmoneysms_bot /sms",
        entities: [{ type: "mention", offset: 0, length: 16 }],
        reply_to_message: { text: `шум перед: ${DEMO_SMS}` },
        quote: { text: DEMO_SMS },
      },
      answerGuestQuery,
    };

    await answerGuestMessage(ctx, corpus, { dryRun: false });

    expect(guestMessageText(answerGuestQuery)).toBe(RECOGNIZED);
  });

  it("stays silent (no answerGuestQuery) when the call carries no /sms", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = {
      // A mention + reply but no /sms token: someone talking about the bot, not
      // summoning it. The handler must return without answering so the webhook
      // still acks 200 (no head-of-line poisoning).
      guestMessage: {
        text: "@zenmoneysms_bot",
        entities: [{ type: "mention", offset: 0, length: 16 }],
        reply_to_message: { text: DEMO_SMS },
      },
      answerGuestQuery,
    };

    await answerGuestMessage(ctx, corpus, { dryRun: false });

    expect(answerGuestQuery).not.toHaveBeenCalled();
  });

  it("ignores a context with no guest message", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = { answerGuestQuery };

    await answerGuestMessage(ctx, corpus, { dryRun: false });

    expect(answerGuestQuery).not.toHaveBeenCalled();
  });

  it("answers the initializing stub when the corpus is not ready yet", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const ctx: GuestQueryContext = { guestMessage, answerGuestQuery };

    await answerGuestMessage(ctx, null, { dryRun: false });

    expect(guestMessageText(answerGuestQuery)).toBe(INITIALIZING_MESSAGE);
  });

  it("does not rethrow when answerGuestQuery rejects, so the webhook can still ack 200", async () => {
    const answerGuestQuery = mock().mockRejectedValue(new ExpiredQueryError());
    const errWrite = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );
    const ctx: GuestQueryContext = { guestMessage, answerGuestQuery };

    await expect(
      answerGuestMessage(ctx, corpus, { dryRun: false })
    ).resolves.toBeUndefined();

    expect(answerGuestQuery).toHaveBeenCalledTimes(1);
    expect(errWrite).toHaveBeenCalledWith(
      expect.stringContaining("answerGuestQuery failed")
    );
  });

  it("prints the reply instead of sending it in dry-run", async () => {
    const answerGuestQuery = mock().mockResolvedValue({});
    const outWrite = spyOn(process.stdout, "write").mockImplementation(
      () => true
    );
    const ctx: GuestQueryContext = { guestMessage, answerGuestQuery };

    await answerGuestMessage(ctx, corpus, { dryRun: true });

    expect(answerGuestQuery).not.toHaveBeenCalled();
    expect(outWrite).toHaveBeenCalledWith(`${RECOGNIZED}\n`);
  });
});

describe("answerPrivateMessage", () => {
  it("reports a delivery error even when it cannot be retried", async () => {
    const error = new TooManyRequestsError();
    const reply = mock().mockRejectedValue(error);
    const onDeliveryError = mock().mockResolvedValue(undefined);
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerPrivateMessage({ message: { text: DEMO_SMS }, reply }, corpus, {
      dryRun: false,
      onDeliveryError,
    });

    expect(reply).toHaveBeenCalledTimes(1);
    expect(onDeliveryError.mock.calls[0]?.[0]).toMatchObject({
      method: "reply",
      sms: DEMO_SMS,
      error,
      retry: "not-attempted",
    });
  });

  it("acknowledges an admin notification failure without recursively reporting it", async () => {
    const reply = mock().mockRejectedValue(new TooManyRequestsError());
    const onDeliveryError = mock().mockRejectedValue(
      new Error("admin blocked bot")
    );
    const errWrite = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );

    await expect(
      answerPrivateMessage({ message: { text: DEMO_SMS }, reply }, corpus, {
        dryRun: false,
        onDeliveryError,
      })
    ).resolves.toBeUndefined();

    expect(onDeliveryError).toHaveBeenCalledTimes(1);
    expect(errWrite).toHaveBeenCalledWith(
      expect.stringContaining("Admin notification failed")
    );
  });

  it("does not report a successful response or dry-run", async () => {
    const reply = mock().mockResolvedValue({});
    const onDeliveryError = mock().mockResolvedValue(undefined);
    spyOn(process.stdout, "write").mockImplementation(() => true);

    await answerPrivateMessage({ message: { text: DEMO_SMS }, reply }, corpus, {
      dryRun: false,
      onDeliveryError,
    });
    await answerPrivateMessage({ message: { text: DEMO_SMS }, reply }, corpus, {
      dryRun: true,
      onDeliveryError,
    });

    expect(onDeliveryError).not.toHaveBeenCalled();
  });

  it("retries without zensms links after ENTITIES_TOO_LONG", async () => {
    const reply = mock()
      .mockRejectedValueOnce(entitiesTooLongError("sendMessage"))
      .mockResolvedValue({});
    spyOn(process.stderr, "write").mockImplementation(() => true);

    await answerPrivateMessage({ message: { text: DEMO_SMS }, reply }, corpus, {
      dryRun: false,
    });

    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0]?.[0]).toBe(RECOGNIZED);
    expect(reply.mock.calls[1]).toEqual([
      `main:\n- <a href="${SBER_URL}">sberbank/12</a>`,
      { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
    ]);
  });

  it("recognizes the whole message text and replies with the formats", async () => {
    const reply = mock().mockResolvedValue({});
    const ctx: PrivateMessageContext = { message: { text: DEMO_SMS }, reply };

    await answerPrivateMessage(ctx, corpus, { dryRun: false });

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0]?.[0]).toBe(RECOGNIZED);
    expect(reply.mock.calls[0]?.[1]).toEqual({
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  it("strips a leading /sms and recognizes the payload", async () => {
    const reply = mock().mockResolvedValue({});
    const ctx: PrivateMessageContext = {
      message: { text: `/sms ${DEMO_SMS}` },
      reply,
    };

    await answerPrivateMessage(ctx, corpus, { dryRun: false });

    expect(reply.mock.calls[0]?.[0]).toBe(RECOGNIZED);
  });

  for (const command of ["/start", "/help", "/sms"]) {
    it(`sends an HTML-safe usage hint for ${command}`, async () => {
      const reply = mock().mockResolvedValue({});
      const ctx: PrivateMessageContext = {
        message: { text: command },
        reply,
      };

      await answerPrivateMessage(ctx, corpus, { dryRun: false });

      expect(reply.mock.calls[0]?.[0]).toContain("&lt;текст&gt;");
      expect(reply.mock.calls[0]?.[0]).not.toContain("<");
      expect(reply.mock.calls[0]?.[1]).toEqual({
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
    });
  }

  it("answers the direct usage hint for a textless message", async () => {
    const reply = mock().mockResolvedValue({});
    const ctx: PrivateMessageContext = { message: {}, reply };

    await answerPrivateMessage(ctx, corpus, { dryRun: false });

    expect(reply.mock.calls[0]?.[0]).toBe(DIRECT_USAGE_HINT);
  });

  it("answers the initializing stub when the corpus is not ready yet", async () => {
    const reply = mock().mockResolvedValue({});
    const ctx: PrivateMessageContext = { message: { text: DEMO_SMS }, reply };

    await answerPrivateMessage(ctx, null, { dryRun: false });

    expect(reply.mock.calls[0]?.[0]).toBe(INITIALIZING_MESSAGE);
  });

  it("does not rethrow when reply rejects, so the webhook can still ack 200", async () => {
    const reply = mock().mockRejectedValue(new TooManyRequestsError());
    const errWrite = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );
    const ctx: PrivateMessageContext = { message: { text: DEMO_SMS }, reply };

    await expect(
      answerPrivateMessage(ctx, corpus, { dryRun: false })
    ).resolves.toBeUndefined();

    expect(reply).toHaveBeenCalledTimes(1);
    expect(errWrite).toHaveBeenCalledWith(
      expect.stringContaining("reply failed")
    );
  });

  it("prints the reply instead of sending it in dry-run", async () => {
    const reply = mock().mockResolvedValue({});
    const outWrite = spyOn(process.stdout, "write").mockImplementation(
      () => true
    );
    const ctx: PrivateMessageContext = { message: { text: DEMO_SMS }, reply };

    await answerPrivateMessage(ctx, corpus, { dryRun: true });

    expect(reply).not.toHaveBeenCalled();
    expect(outWrite).toHaveBeenCalledWith(`${RECOGNIZED}\n`);
  });
});
