import { exportQuoteToPowerPoint } from "c/pptxExport";

function sampleQuote(overrides = {}) {
  return {
    locations: 500,
    serviceTier: "Advanced",
    termLabel: "36 months (standard)",
    discountPercent: 0,
    lines: [
      { description: "Ignite Platform (Advanced) — 500 locations", totalPrice: 148500, isOneTime: false },
      { description: "Setup fee", totalPrice: 10000, isOneTime: true }
    ],
    recurringTotal: 148500,
    grandTotal: 158500,
    fileName: "Test Quote.pptx",
    ...overrides
  };
}

describe("exportQuoteToPowerPoint", () => {
  let createObjectURLMock;
  let revokeObjectURLMock;
  let clickMock;
  let blobPartsByCall;
  const OriginalBlob = global.Blob;

  beforeEach(() => {
    createObjectURLMock = jest.fn(() => "blob:mock-url");
    revokeObjectURLMock = jest.fn();
    global.URL.createObjectURL = createObjectURLMock;
    global.URL.revokeObjectURL = revokeObjectURLMock;
    clickMock = jest.fn();
    const originalCreateElement = document.createElement.bind(document);
    jest.spyOn(document, "createElement").mockImplementation((tagName) => {
      const el = originalCreateElement(tagName);
      if (tagName === "a") {
        el.click = clickMock;
      }
      return el;
    });

    // jsdom's Blob doesn't implement arrayBuffer()/text() - capture the raw parts passed to
    // the constructor instead of trying to read the Blob back out.
    blobPartsByCall = [];
    global.Blob = jest.fn(function (parts, options) {
      blobPartsByCall.push(parts);
      return new OriginalBlob(parts, options);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.Blob = OriginalBlob;
  });

  it("triggers a download with a .pptx filename", () => {
    exportQuoteToPowerPoint(sampleQuote());

    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    const blob = createObjectURLMock.mock.calls[0][0];
    // application/octet-stream, not the real OOXML MIME type - Lightning Web Security only
    // allows Blob() a small allowlist of types, and the .pptx extension on the download
    // attribute (not this declared type) is what drives how the file opens.
    expect(blob.type).toBe("application/octet-stream");
    expect(clickMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-url");
  });

  it("falls back to a default filename when none is provided", () => {
    exportQuoteToPowerPoint(sampleQuote({ fileName: undefined }));

    const anchorCreateCall = document.createElement.mock.results.find(
      (result) => result.value.tagName === "A"
    );
    expect(anchorCreateCall.value.download).toBe("SMG Pricing Quote.pptx");
  });

  it("produces a well-formed ZIP (starts with the PK local-file-header signature)", () => {
    exportQuoteToPowerPoint(sampleQuote());

    const bytes = blobPartsByCall[0][0];
    expect(bytes[0]).toBe(0x50); // "P"
    expect(bytes[1]).toBe(0x4b); // "K"
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
  });

  // The ZIP is written with "store" (no compression), so entries can be read straight out of
  // the local file headers.
  function readPackage() {
    const bytes = blobPartsByCall[0][0];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const parts = {};
    let pos = 0;
    while (view.getUint32(pos, true) === 0x04034b50) {
      const size = view.getUint32(pos + 18, true);
      const nameLength = view.getUint16(pos + 26, true);
      const extraLength = view.getUint16(pos + 28, true);
      const nameStart = pos + 30;
      const dataStart = nameStart + nameLength + extraLength;
      const name = Buffer.from(bytes.slice(nameStart, nameStart + nameLength)).toString("utf8");
      parts[name] = Buffer.from(bytes.slice(dataStart, dataStart + size)).toString("utf8");
      pos = dataStart + size;
    }
    return parts;
  }

  function relationships(xml) {
    return Array.from(
      xml.matchAll(/<Relationship [^>]*Type="([^"]+)"[^>]*Target="([^"]+)"/g)
    ).map(([, type, target]) => ({ type: type.split("/").pop(), target }));
  }

  // Resolves a relationship target against the folder of the part that owns the .rels file.
  function resolveTarget(relsName, target) {
    // "ppt/_rels/presentation.xml.rels" -> "ppt/"; the package-level "_rels/.rels" -> "".
    const ownerDir = relsName.replace(/_rels\/[^/]*\.rels$/, "");
    const segments = (ownerDir + target).split("/");
    const resolved = [];
    for (const segment of segments) {
      if (segment === "..") {
        resolved.pop();
      } else if (segment && segment !== ".") {
        resolved.push(segment);
      }
    }
    return resolved.join("/");
  }

  // These are what PowerPoint needs to open the file without "Repair" - and to open a
  // downloaded copy in Protected View without the user having to Unblock it first.
  it("includes every part PowerPoint requires to open the file without repair", () => {
    exportQuoteToPowerPoint(sampleQuote());
    const parts = readPackage();

    expect(Object.keys(parts)[0]).toBe("[Content_Types].xml");
    expect(
      relationships(parts["ppt/slideLayouts/_rels/slideLayout1.xml.rels"])
    ).toContainEqual({ type: "slideMaster", target: "../slideMasters/slideMaster1.xml" });

    const presentationRelTypes = relationships(
      parts["ppt/_rels/presentation.xml.rels"]
    ).map((rel) => rel.type);
    expect(presentationRelTypes).toEqual(
      expect.arrayContaining(["slideMaster", "slide", "presProps", "theme"])
    );
    expect(parts["ppt/presProps.xml"]).toContain("<p:presentationPr");
    expect(parts["ppt/slideMasters/slideMaster1.xml"]).toContain("<p:txStyles>");
    expect(parts["docProps/core.xml"]).not.toMatch(/\.\d{3}Z</);
  });

  it("has a content type for every part and a real part behind every relationship", () => {
    exportQuoteToPowerPoint(sampleQuote());
    const parts = readPackage();
    const contentTypes = parts["[Content_Types].xml"];

    for (const name of Object.keys(parts)) {
      if (name === "[Content_Types].xml" || name.endsWith(".rels")) {
        continue;
      }
      expect(contentTypes).toContain(`PartName="/${name}"`);
    }

    for (const relsName of Object.keys(parts).filter((name) => name.endsWith(".rels"))) {
      for (const rel of relationships(parts[relsName])) {
        expect(Object.keys(parts)).toContain(resolveTarget(relsName, rel.target));
      }
    }
  });

  it("writes only well-formed XML, even with special characters in line items", () => {
    exportQuoteToPowerPoint(
      sampleQuote({
        lines: [
          { description: `Pulse & <Long Form> "quoted" it's — ©`, totalPrice: 1, isOneTime: false },
          { description: "Superorder (Pricing TBD)", totalPrice: 0, isOneTime: false, isPriceTbd: true }
        ]
      })
    );
    const parts = readPackage();

    for (const [name, xml] of Object.entries(parts)) {
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      expect({ name, error: doc.getElementsByTagName("parsererror").length }).toEqual({
        name,
        error: 0
      });
    }
    expect(parts["ppt/slides/slide1.xml"]).toContain("<a:t>TBD</a:t>");
  });

  it("does not throw when there are no line items", () => {
    expect(() =>
      exportQuoteToPowerPoint(sampleQuote({ lines: [] }))
    ).not.toThrow();
  });
});
