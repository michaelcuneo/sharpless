// ───────────────────────────────────────────────
// 📦 Minimal ZIP Writer (no dependencies, 100% browser safe)
// ───────────────────────────────────────────────
export async function createZipFile(files: { name: string; blob: Blob }[]): Promise<Blob> {
	const encoder = new TextEncoder();
	const fileRecords: { header: Uint8Array; data: Uint8Array; name: string }[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;

	for (const f of files) {
		const nameBytes = encoder.encode(f.name);
		const data = new Uint8Array(await f.blob.arrayBuffer());
		const crc = crc32(data);

		// Local file header
		const header = new Uint8Array(30 + nameBytes.length);
		const dv = new DataView(header.buffer);
		dv.setUint32(0, 0x04034b50, true); // local file header signature
		dv.setUint16(4, 20, true); // version
		dv.setUint16(6, 0, true); // general purpose bit flag
		dv.setUint16(8, 0, true); // compression method (store)
		dv.setUint16(10, 0, true); // file mod time
		dv.setUint16(12, 0, true); // file mod date
		dv.setUint32(14, crc, true); // crc32
		dv.setUint32(18, data.length, true); // compressed size
		dv.setUint32(22, data.length, true); // uncompressed size
		dv.setUint16(26, nameBytes.length, true); // file name length
		header.set(nameBytes, 30);

		fileRecords.push({ header, data, name: f.name });

		// Central directory record
		const centralHeader = new Uint8Array(46 + nameBytes.length);
		const c = new DataView(centralHeader.buffer);
		c.setUint32(0, 0x02014b50, true); // central file header signature
		c.setUint16(4, 20, true);
		c.setUint16(6, 20, true);
		c.setUint32(16, crc, true);
		c.setUint32(20, data.length, true);
		c.setUint32(24, data.length, true);
		c.setUint16(28, nameBytes.length, true);
		c.setUint32(42, offset, true); // relative offset
		centralHeader.set(nameBytes, 46);
		central.push(centralHeader);

		offset += header.length + data.length;
	}

	const centralSize = central.reduce((a, c) => a + c.length, 0);
	const centralOffset = offset;

	// End of central directory
	const end = new Uint8Array(22);
	const e = new DataView(end.buffer);
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(8, fileRecords.length, true);
	e.setUint16(10, fileRecords.length, true);
	e.setUint32(12, centralSize, true);
	e.setUint32(16, centralOffset, true);

	// Combine everything into one Blob
	const parts: BlobPart[] = [];
	for (const rec of fileRecords) parts.push(rec.header, rec.data);
	for (const c of central) parts.push(c);
	parts.push(end);
	return new Blob(parts, { type: 'application/zip' });
}

// ───────────────────────────────────────────────
// ⚙️ CRC32 (required for ZIP integrity)
// ───────────────────────────────────────────────
const crcTable = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(buf: Uint8Array): number {
	let crc = -1;
	for (let i = 0; i < buf.length; i++) {
		crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
	}
	return (crc ^ -1) >>> 0;
}
