import type { FastifyPluginAsync } from "fastify";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
  Table, TableRow, TableCell, WidthType, BorderStyle,
} from "docx";

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const DOCS_DIR = process.env.VERCEL ? "/tmp/documents" : join(PROJECT_ROOT, "data/documents");

/** Convert markdown text to docx Document */
function mdToDocx(markdown: string): Document {
  const lines = markdown.split("\n");
  const children: Paragraph[] = [];

  let inTable = false;
  let tableRows: string[][] = [];

  function flushTable() {
    if (tableRows.length === 0) return;
    const rows = tableRows.filter(r => !r.every(c => /^[-|:\s]+$/.test(c))); // skip separator rows
    if (rows.length > 0) {
      try {
        const table = new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: rows.map((cells, i) =>
            new TableRow({
              children: cells.map(cell =>
                new TableCell({
                  width: { size: Math.floor(100 / cells.length), type: WidthType.PERCENTAGE },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1, color: "cccccc" },
                    bottom: { style: BorderStyle.SINGLE, size: 1, color: "cccccc" },
                    left: { style: BorderStyle.SINGLE, size: 1, color: "cccccc" },
                    right: { style: BorderStyle.SINGLE, size: 1, color: "cccccc" },
                  },
                  children: [new Paragraph({
                    children: [new TextRun({
                      text: cell.trim(),
                      bold: i === 0,
                      size: 20,
                    })],
                  })],
                })
              ),
            })
          ),
        });
        children.push(new Paragraph({ children: [] })); // spacer
        children.push(table as unknown as Paragraph); // docx typing workaround
      } catch { /* skip malformed tables */ }
    }
    tableRows = [];
    inTable = false;
  }

  for (const line of lines) {
    // Table row
    if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
      inTable = true;
      const cells = line.split("|").slice(1, -1).map(c => c.trim());
      tableRows.push(cells);
      continue;
    } else if (inTable) {
      flushTable();
    }

    const trimmed = line.trim();
    if (!trimmed) {
      children.push(new Paragraph({ children: [] }));
      continue;
    }

    // Headings
    if (trimmed.startsWith("# ")) {
      children.push(new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [new TextRun({ text: trimmed.slice(2) })],
      }));
    } else if (trimmed.startsWith("## ")) {
      children.push(new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: trimmed.slice(3) })],
      }));
    } else if (trimmed.startsWith("### ")) {
      children.push(new Paragraph({
        heading: HeadingLevel.HEADING_3,
        children: [new TextRun({ text: trimmed.slice(4) })],
      }));
    }
    // Bullet points
    else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      const text = trimmed.slice(2);
      children.push(new Paragraph({
        bullet: { level: 0 },
        children: parseInlineFormatting(text),
      }));
    }
    // Regular paragraph
    else {
      children.push(new Paragraph({
        children: parseInlineFormatting(trimmed),
      }));
    }
  }

  if (inTable) flushTable();

  return new Document({
    sections: [{ children }],
  });
}

/** Parse **bold** and regular text */
function parseInlineFormatting(text: string): TextRun[] {
  const runs: TextRun[] = [];
  const parts = text.split(/(\*\*[^*]+\*\*)/);
  for (const part of parts) {
    if (part.startsWith("**") && part.endsWith("**")) {
      runs.push(new TextRun({ text: part.slice(2, -2), bold: true, size: 22 }));
    } else {
      runs.push(new TextRun({ text: part, size: 22 }));
    }
  }
  return runs;
}

/** Reduce any client-supplied name to a plain file stem inside DOCS_DIR. */
function safeBaseName(name: string): string {
  return (
    basename(name)
      .replace(/\.(docx|md|txt)$/i, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/\.{2,}/g, ".") // lookupBaseName rejects "..", so never produce it
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, 100) || "document"
  );
}

/** Same stem as before this change (extension stripped), or null if it could escape DOCS_DIR. */
function lookupBaseName(id: string): string | null {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..") || id.includes("\0")) return null;
  return id.replace(/\.(docx|md|txt)$/, "");
}

export const documentRoutes: FastifyPluginAsync = async (app) => {
  // Save a generated document. The browser has already put real patient
  // details back into the text, so this file never passed through the cloud.
  app.post<{ Body: { filename?: unknown; content?: unknown } }>("/documents", async (req, reply) => {
    const { filename, content } = req.body ?? {};
    if (typeof content !== "string" || !content.trim()) {
      return reply.status(400).send({ error: "content is required" });
    }
    const stem = safeBaseName(typeof filename === "string" ? filename : "document");
    await mkdir(DOCS_DIR, { recursive: true });
    // "wx" fails if the file exists, so two saves with the same name can't overwrite each other.
    for (let i = 1; i < 1000; i++) {
      const name = i === 1 ? stem : `${stem}-${i}`;
      try {
        await writeFile(join(DOCS_DIR, name + ".md"), content, { encoding: "utf-8", flag: "wx" });
        return { filename: name + ".md" };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
    return reply.status(409).send({ error: "Too many documents with this name" });
  });

  app.get<{ Params: { id: string } }>("/documents/:id/text", async (req, reply) => {
    const baseName = lookupBaseName(req.params.id);
    if (!baseName) return reply.status(404).send({ error: "Document not found" });
    for (const ext of [".md", ".txt"]) {
      try {
        return { name: baseName, content: await readFile(join(DOCS_DIR, baseName + ext), "utf-8") };
      } catch {
        continue;
      }
    }
    return reply.status(404).send({ error: "Document not found" });
  });

  // Serve a document as .docx
  app.get<{ Params: { id: string } }>("/documents/:id", async (req, reply) => {
    // Try .md source file
    const baseName = lookupBaseName(req.params.id);
    if (!baseName) return reply.status(404).send({ error: "Document not found" });
    const mdPath = join(DOCS_DIR, baseName + ".md");
    const txtPath = join(DOCS_DIR, baseName + ".txt");

    let content: string;
    try {
      content = await readFile(mdPath, "utf-8");
    } catch {
      try {
        content = await readFile(txtPath, "utf-8");
      } catch {
        return reply.status(404).send({ error: "Document not found" });
      }
    }

    // Convert to docx
    const doc = mdToDocx(content);
    const buffer = await Packer.toBuffer(doc);

    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    reply.header("Content-Disposition", `attachment; filename="${baseName}.docx"`);
    return reply.send(buffer);
  });

  // List all documents
  app.get("/documents", async () => {
    const files = await readdir(DOCS_DIR).catch(() => []);
    return files.filter(f => f.endsWith(".md") || f.endsWith(".txt"));
  });
};
