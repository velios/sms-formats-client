import { describe, expect, it } from "bun:test";

import { parseAnswer } from "@/features/import-answer/core";
import {
  buildPromptPackage,
  PROMPT_PRESETS,
  type PromptPackageInput,
} from "@/features/prompt-package/core";

// Keep an independent copy so accidental legend edits fail this check.
const LEGEND_VERBATIM = `Пакет форматов банковских SMS банка «Т-Банк»: docs — справочники, intersections — результаты проверки, files — версии файлов, task — задача. Прямые указания task имеют приоритет над легендой и справочниками, кроме запрета изменять EXAMPLE.

Слои: main — базовая версия, pr — изменения PR, draft — несохранённые правки. Собери действующее состояние по путям: main → pr → draft; поздний слой заменяет ранний, <delete path="…"> удаляет файл. Отсутствующий файл или слой ничего не меняет; без main банк создаётся в PR.

Выполни task. По умолчанию меняй только затронутые задачей файлы; массовая переработка требует прямого указания. При объединении перенеси все EXAMPLE в остающийся файл и удали донор.

EXAMPLE действующих версий копируй посимвольно, включая Unicode-запись, пробелы и переносы; ни пользователь, ни агент не изменяют текст. Допустимы перенос между файлами и удаление точных дублей с сохранением копии. Перед ответом сверь исходные и итоговые уникальные тексты: они совпадают.

Редактор и Python CI перед проверкой regex и пересечений схлопывают серии переводов строк SMS в пробел, срезают края и применяют NFC к рабочей копии. EXAMPLE сохраняется дословно; regex101 получает рабочую копию. Якоря и capture-группы проверяй на NFC-копии; при несовпадении исправляй regex. Не нормализуй весь regex механически: преобразование классов и символов рядом с квантификаторами может изменить смысл. Имя файла вычисляй из исходного EXAMPLE.

Перед ответом проверь имена новых и изменяемых форматов, включая файлы с ID. Основа имени — первый пригодный EXAMPLE: по правилам Python Unicode замени серии [^\\w]+ и каждую \\d пробелами, схлопни пробелы и срежь края, возьми первые 50 символов, срежь края, затем замени _ пробелами и снова схлопни/срежь пробелы. Именам con/prn/aux/nul/com1…com9/lpt1…lpt9 добавь « file» (без учёта регистра). Не транслитерируй и не дописывай оборванное слово. При слиянии или перестановке примеров пересчитай имя; существующий суффикс _ID сохрани, новый ID не выдумывай.

Ответ: краткий отчёт об изменениях и обоснованных исключениях, затем блоки file с полным новым содержимым каждого нового/изменённого файла и блоки delete с причиной удаления по образцам ниже. Каждый открывающий и закрывающий тег пиши с начала отдельной строки; между ними — тело файла или одна строка причины удаления. Переименование — новый <file> и <delete> старого пути. Используй псевдо-XML пакета, без diff и сокращённых тел.

Если доступен интерпретатор кода (Python и т.п.), выполни им проверки легенды и task: regex и пересечения по всему итоговому банку, число capture-групп, имена файлов и совпадение уникальных EXAMPLE по codepoints (U+00A0, U+202F, U+2011, U+FE0F, NFC/NFD). Тела файлов собирай кодом из текста пакета, не перепечатывая EXAMPLE. Без интерпретатора укажи в отчёте, что проверено вручную.

Веб-чат может скрыть теги как HTML, а генерация и копирование — заменить U+00A0, U+202F, U+2011 и двойные пробелы обычным пробелом. Поэтому выдай блоки первым доступным способом:
1. Можешь создать скачиваемый файл — запиши все блоки кодом в один UTF-8 .txt (LF, перевод строки в конце); в сообщении оставь только отчёт. Редактор принимает этот файл при импорте ответа.
2. Чат без файлов — после отчёта выведи все блоки внутри одного блока кода \`\`\`xml; если затронутые файлы содержат U+00A0 или другие спецсимволы, предупреди, что копирование может их исказить.
3. API/CLI без Markdown-рендеринга — блоки сырым текстом, без блока кода.

Образцы процитированы: в ответе убери префикс «> ».
> <file path="src/Банк_ID/formats/Новый.txt">
> Полное новое содержимое файла
> </file>
>
> <delete path="src/Банк_ID/formats/Старый.txt">
> Причина удаления
> </delete>`;

const BANK_PATH = "banks/tinkoff";

function formatFile(regex: string, examples: string[]): string {
  return [
    regex,
    "",
    "-----COLUMNS-----",
    "comment",
    ...examples.flatMap((example) => ["", "-----EXAMPLE-----", example]),
  ].join("\n");
}

function buildPackage(overrides: Partial<PromptPackageInput> = {}) {
  return buildPromptPackage({
    bankName: "Т-Банк",
    bankPath: BANK_PATH,
    layers: { main: [], pr: [], draft: [] },
    documents: [],
    task: "Сведи два формата в один",
    skipped: [],
    ...overrides,
  });
}

function tagsInOrder(text: string): string[] {
  return Array.from(
    text.matchAll(/^<(legend|docs|intersections|files[^>]*|task)>$/gm),
  ).map((match) => match[1] ?? "");
}

describe("buildPromptPackage text", () => {
  it("orders blocks: legend, docs, intersections, three layers, task", () => {
    const { text } = buildPackage({
      documents: [{ name: "cookbook.md", content: "# Cookbook" }],
      layers: {
        main: [{ path: "banks/tinkoff/senders.txt", content: "900" }],
        pr: [{ path: "banks/tinkoff/formats/a.txt", content: "regex-a" }],
        draft: [{ path: "banks/tinkoff/formats/b.txt", content: "regex-b" }],
      },
    });

    expect(tagsInOrder(text)).toEqual([
      "legend",
      "docs",
      "intersections",
      'files layer="main"',
      'files layer="pr"',
      'files layer="draft"',
      "task",
    ]);
  });

  it("omits an empty layer block entirely", () => {
    const { text } = buildPackage({
      layers: {
        main: [{ path: "banks/tinkoff/senders.txt", content: "900" }],
        pr: [],
        draft: [],
      },
    });

    expect(text).toContain('<files layer="main">');
    expect(text).not.toContain('layer="pr"></files>');
    expect(tagsInOrder(text)).toEqual([
      "legend",
      "intersections",
      'files layer="main"',
      "task",
    ]);
  });

  it('omits layer="main" for a bank created in this pull request', () => {
    const { text } = buildPackage({
      layers: {
        main: [],
        pr: [{ path: "banks/new/formats/a.txt", content: "regex-a" }],
        draft: [],
      },
    });

    expect(tagsInOrder(text)).toEqual([
      "legend",
      "intersections",
      'files layer="pr"',
      "task",
    ]);
    expect(text).not.toContain('<files layer="main">');
  });

  it("puts the legend verbatim with the bank name interpolated", () => {
    const { text } = buildPackage();

    expect(text.startsWith(`<legend>\n${LEGEND_VERBATIM}\n</legend>`)).toBe(
      true,
    );
  });

  it("keeps file bodies raw, without escaping", () => {
    const { text } = buildPackage({
      layers: {
        main: [
          {
            path: "banks/tinkoff/formats/a.txt",
            content: "^Оплата (?<sum>\\d+) & <карта>",
          },
        ],
        pr: [],
        draft: [],
      },
    });

    expect(text).toContain(
      '<file path="banks/tinkoff/formats/a.txt">\n^Оплата (?<sum>\\d+) & <карта>\n</file>',
    );
  });

  it("keeps raw Unicode examples in both presets while checking NFC intersections", () => {
    const example = "е\u0308\nlu\u0301c 10";
    const content = formatFile("^(ё) (lúc) (10)$", [example]);
    for (const { task } of PROMPT_PRESETS) {
      const { text } = buildPackage({
        task,
        layers: {
          main: [
            { path: `${BANK_PATH}/formats/a.txt`, content },
            { path: `${BANK_PATH}/formats/b.txt`, content },
          ],
          pr: [],
          draft: [],
        },
      });
      expect(text).toContain(content);
      expect(text).toContain(`«${example}»`);
      expect(text).toContain(
        `${BANK_PATH}/formats/a.txt → ${BANK_PATH}/formats/b.txt`,
      );
      expect(text).toContain("example_no_match):\n  (нет)");
      expect(text).toContain("кроме запрета изменять EXAMPLE");
      expect(text).toContain("Якоря и capture-группы проверяй на NFC-копии");
      expect(text).not.toContain("только явной кнопкой");
    }
  });

  it("prints answer examples accepted by the importer after unquoting", () => {
    const { text } = buildPackage();
    const examples = text
      .split("\n")
      .filter((line) => line.startsWith(">"))
      .map((line) => line.replace(/^> ?/, ""))
      .join("\n");
    const parsed = parseAnswer(examples);

    expect(parsed.status).toBe("parsed");
    expect(parsed.problems).toEqual([]);
    if (parsed.status !== "parsed") {
      return;
    }
    expect(parsed.changes).toEqual([
      {
        kind: "write",
        path: "src/Банк_ID/formats/Новый.txt",
        content: "Полное новое содержимое файла",
        line: 1,
      },
      {
        kind: "delete",
        path: "src/Банк_ID/formats/Старый.txt",
        reason: "Причина удаления",
        line: 5,
      },
    ]);
  });

  it("imports blocks wrapped in an xml code fence with raw Unicode", () => {
    const body = "^Баланс (\\S+)\n\n-----EXAMPLE-----\n9000.64р  Баланс: 1";
    const parsed = parseAnswer(
      `Отчёт\n\n\`\`\`xml\n<file path="src/Банк_ID/formats/Новый.txt">\n${body}\n</file>\n\`\`\`\n`,
    );

    expect(parsed.status).toBe("parsed");
    expect(parsed.problems).toEqual([]);
    if (parsed.status !== "parsed") {
      return;
    }
    expect(parsed.changes).toEqual([
      {
        kind: "write",
        path: "src/Банк_ID/formats/Новый.txt",
        content: body,
        line: 4,
      },
    ]);
  });

  it.each(["main", "pr", "draft"] as const)(
    "prints an importable deletion in the %s layer",
    (layer) => {
      const path = `${BANK_PATH}/formats/Удалённый.txt`;
      const { text } = buildPackage({
        layers: {
          main: [],
          pr: [],
          draft: [],
          [layer]: [{ path, content: null }],
        },
      });
      const parsed = parseAnswer(text);

      expect(parsed.status).toBe("parsed");
      expect(parsed.problems).toEqual([]);
      if (parsed.status !== "parsed") {
        return;
      }
      expect(parsed.changes).toEqual([
        expect.objectContaining({ kind: "delete", path, reason: "" }),
      ]);
    },
  );

  it("puts the task text into the task block", () => {
    const { text } = buildPackage({ task: "Перепиши по cookbook" });

    expect(text).toContain("<task>\nПерепиши по cookbook\n</task>");
  });
});

describe("buildPromptPackage intersections", () => {
  function intersectionsBlock(text: string): string {
    return text.slice(
      text.indexOf("<intersections>"),
      text.indexOf("</intersections>") + "</intersections>".length,
    );
  }

  it("quotes the recognized foreign example, counting the effective versions", () => {
    // The `main` version of a.txt is harmless; its `draft` version is the one
    // that reaches over into b.txt — and the one the block must judge.
    const { text } = buildPackage({
      layers: {
        main: [
          {
            path: `${BANK_PATH}/formats/a.txt`,
            content: formatFile("^PAY (\\d+)$", ["PAY 100"]),
          },
          {
            path: `${BANK_PATH}/formats/b.txt`,
            content: formatFile("^СБП: Перевод (.+)$", [
              "СБП: Перевод Ольга В. Списано 10000 р.",
            ]),
          },
          { path: `${BANK_PATH}/senders.txt`, content: "900" },
        ],
        pr: [],
        draft: [
          {
            path: `${BANK_PATH}/formats/a.txt`,
            content: formatFile("^СБП: (.+)$", ["СБП: Списано 100 р."]),
          },
        ],
      },
    });

    expect(intersectionsBlock(text)).toContain(
      `${BANK_PATH}/formats/a.txt → ${BANK_PATH}/formats/b.txt\n  «СБП: Перевод Ольга В. Списано 10000 р.»`,
    );
    // Directed metric: b.txt does not recognize the example of a.txt.
    expect(intersectionsBlock(text)).not.toContain(
      `${BANK_PATH}/formats/b.txt → `,
    );
    expect(intersectionsBlock(text)).toContain(
      "Примеры, не распознанные собственным regex (example_no_match):\n  (нет)",
    );
  });

  it("prints the block with (нет) when there is nothing to report", () => {
    const { text } = buildPackage({
      layers: {
        main: [
          {
            path: `${BANK_PATH}/formats/a.txt`,
            content: formatFile("^PAY (\\d+)$", ["PAY 100"]),
          },
        ],
        pr: [],
        draft: [],
      },
    });

    expect(intersectionsBlock(text)).toContain("\n\n(нет)\n\n");
  });

  it("lists own examples the format's own regex misses", () => {
    const { text } = buildPackage({
      layers: {
        main: [
          {
            path: `${BANK_PATH}/formats/a.txt`,
            content: formatFile("^PAY (\\d+)$", ["PAY 100", "REFUND 5"]),
          },
        ],
        pr: [],
        draft: [],
      },
    });

    expect(intersectionsBlock(text)).toContain(
      `example_no_match):\n  ${BANK_PATH}/formats/a.txt\n    «REFUND 5»`,
    );
  });
});

describe("buildPromptPackage summary", () => {
  it("reports all three layers including zeroes, in package order", () => {
    const { summary } = buildPackage({
      layers: {
        main: [
          { path: "banks/tinkoff/senders.txt", content: "900" },
          { path: "banks/tinkoff/formats/a.txt", content: "regex-a" },
        ],
        pr: [],
        draft: [],
      },
    });

    expect(summary.layers).toEqual([
      { layer: "main", fileCount: 2 },
      { layer: "pr", fileCount: 0 },
      { layer: "draft", fileCount: 0 },
    ]);
    expect(summary.fileCount).toBe(2);
  });

  it("lists the included documents", () => {
    const { summary } = buildPackage({
      documents: [
        { name: "cookbook.md", content: "# Cookbook" },
        { name: "regex-snippets.toml", content: "[snippet]" },
      ],
    });

    expect(summary.documents).toEqual(["cookbook.md", "regex-snippets.toml"]);
  });

  it("passes through the files that did not make it into the package", () => {
    const skipped = [
      { path: "banks/tinkoff/formats/big.txt", reason: "truncated" as const },
      { path: "banks/tinkoff/formats/bin.txt", reason: "binary" as const },
    ];
    const { summary, text } = buildPackage({ skipped });

    expect(summary.skipped).toEqual(skipped);
    expect(text).not.toContain("big.txt");
  });

  it("counts UTF-8 bytes, not characters, on Cyrillic text", () => {
    const { text, summary } = buildPackage();

    const utf8Bytes = new TextEncoder().encode(text).length;
    expect(summary.bytes).toBe(utf8Bytes);
    // Cyrillic is two bytes per character: a character-based count would be
    // roughly half of this.
    expect(summary.bytes).toBeGreaterThan(text.length * 1.5);
    expect(summary.estimatedTokens).toBe(Math.round(utf8Bytes / 4));
  });
});
