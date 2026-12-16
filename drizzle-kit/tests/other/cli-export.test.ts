import { test as brotest } from '@drizzle-team/brocli';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, assert, expect, test, vi } from 'vitest';
import { ExportConfig } from '../../src/cli/commands/utils';
import { exportRaw } from '../../src/cli/schema';
import { writeStream } from '../../src/cli/utils';
import { wrapParam } from '../../src/cli/validations/common';
import { error } from '../../src/cli/views';
import { createConfig } from './utils';

const originalPrefix = process.env.TEST_CONFIG_PATH_PREFIX;
process.env.TEST_CONFIG_PATH_PREFIX = './tests/cli/';

afterEach(() => {
	if (originalPrefix === undefined) {
		process.env.TEST_CONFIG_PATH_PREFIX = './tests/cli/';
	} else {
		process.env.TEST_CONFIG_PATH_PREFIX = originalPrefix;
	}
});

// good:
// #1 drizzle-kit export --dialect=postgresql --schema=schema.ts
// #3 drizzle-kit export
// #3 drizzle-kit export --config=drizzle1.config.ts

// errors:
// #1 drizzle-kit export --schema=src/schema.ts
// #2 drizzle-kit export --dialect=postgresql
// #3 drizzle-kit export --dialect=postgresql2
// #4 drizzle-kit export --config=drizzle.config.ts --schema=schema.ts
// #5 drizzle-kit export --config=drizzle.config.ts --dialect=postgresql

const filename = join(process.cwd(), 'tests/cli/schema.ts');
test('export #1', async (t) => {
	const res = await brotest(
		exportRaw,
		'--dialect=postgresql --schema=schema.ts',
	);

	if (res.type !== 'handler') assert.fail(res.type, 'handler');

	expect(res.options).toStrictEqual({
		dialect: 'postgresql',
		filenames: [filename],
		sql: true,
		output: 'text',
	});
});

test('export #2', async (t) => {
	const res = await brotest(exportRaw, '');

	if (res.type !== 'handler') assert.fail(res.type, 'handler');
	expect(res.options).toStrictEqual({
		dialect: 'postgresql',
		filenames: [filename],
		sql: true,
		output: 'text',
	});
});

// custom config path
test('export #3', async (t) => {
	const res = await brotest(exportRaw, '--config=expo.config.ts');
	assert.equal(res.type, 'handler');
	if (res.type !== 'handler') assert.fail(res.type, 'handler');
	expect(res.options).toStrictEqual({
		dialect: 'sqlite',
		filenames: [filename],
		sql: true,
		output: 'text',
	});
});

// --- errors ---
test('err #1', async (t) => {
	const res = await brotest(exportRaw, '--schema=src/schema.ts');
	assert.equal(res.type, 'error');
});

test('err #2', async (t) => {
	const res = await brotest(exportRaw, '--dialect=postgresql');
	assert.equal(res.type, 'error');
});

test('err #3', async (t) => {
	const res = await brotest(exportRaw, '--dialect=postgresql2');
	assert.equal(res.type, 'error');
});

test('err #4', async (t) => {
	const res = await brotest(exportRaw, '--config=drizzle.config.ts --schema=schema.ts');
	assert.equal(res.type, 'error');
});

test('err #5', async (t) => {
	const res = await brotest(exportRaw, '--config=drizzle.config.ts --dialect=postgresql');
	assert.equal(res.type, 'error');
});

// should point to test/cli
const prefix = process.env.TEST_CONFIG_PATH_PREFIX || '';
test('validate config #1', async (t) => {
	const { path, name } = createConfig({ dialect: 'postgresql', schema: 'schema.ts' }, prefix);

	const res = await brotest(exportRaw, `--config=${name} --sql=false`);

	unlinkSync(path);
	assert.equal(res.type, 'handler');
	if (res.type !== 'handler') assert.fail(res.type, 'handler');

	const expected: ExportConfig = {
		dialect: 'postgresql',
		filenames: [filename],
		sql: false,
		output: 'text',
	};
	expect(res.options).toStrictEqual(expected);
});
test('validate config #2', async (t) => {
	const { path, name } = createConfig(
		{ dialect: 'postgresql', schema: 'schema.ts' },
		prefix,
	);

	const res = await brotest(exportRaw, `--config=${name} --sql=true`);

	unlinkSync(path);
	assert.equal(res.type, 'handler');
	if (res.type !== 'handler') assert.fail(res.type, 'handler');

	const expected: ExportConfig = {
		dialect: 'postgresql',
		filenames: [filename],
		sql: true,
		output: 'text',
	};
	expect(res.options).toStrictEqual(expected);
});

test('validate config #3', async (t) => {
	const { path, name } = createConfig(
		{ dialect: 'postgresql' },
		prefix,
	);

	const res = await brotest(exportRaw, `--config=${name}`);

	unlinkSync(path);

	expect(res.type).toBe('error');
	if (res.type !== 'error') return;
	expect((res.error as Error).message).toBe(
		[
			error('Please provide required params:'),
			wrapParam('dialect', 'postgresql'),
			wrapParam('schema', undefined),
		].join('\n'),
	);
});

test('validate config #4', async (t) => {
	const { path, name } = createConfig(
		// @ts-expect-error
		{ schema: 'schema.ts' },
		prefix,
	);

	const res = await brotest(exportRaw, `--config=${name}`);

	unlinkSync(path);

	expect(res.type).toBe('error');
	if (res.type !== 'error') return;
	expect((res.error as Error).message).toBe(
		[
			error('Please provide required params:'),
			wrapParam('dialect', undefined),
			wrapParam('schema', 'schema.ts'),
		].join('\n'),
	);
});

test('writeStream waits for backpressured stream before resolving', async () => {
	const chunks: Buffer[] = [];
	let writeCalls = 0;
	let pendingCallbacks = 0;

	const slowStream = new Writable({
		highWaterMark: 1024,
		write(chunk, _encoding, callback) {
			writeCalls += 1;
			pendingCallbacks += 1;
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			setTimeout(() => {
				pendingCallbacks -= 1;
				callback();
			}, 10);
		},
	});

	const line = 'CREATE TABLE "a_table_with_a_long_name" ("id" text PRIMARY KEY);\n';
	const payload = line.repeat(4500); // > 250 KB

	await writeStream(slowStream, payload);

	expect(writeCalls).toBeGreaterThan(0);
	expect(pendingCallbacks).toBe(0);
	expect(Buffer.concat(chunks).toString('utf8')).toBe(payload);
});

test('writeStream resolves cleanly on EPIPE error', async () => {
	const brokenPipe = new Writable({
		write(_chunk, _encoding, callback) {
			const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
			callback(err);
		},
	});

	await expect(writeStream(brokenPipe, 'CREATE TABLE t (id text);\n')).resolves.toBeUndefined();
});

test('writeStream flushes >250 KB to a paused stdout pipe before process.exit(0)', async () => {
	const statements: string[] = [];
	for (let i = 0; i < 2100; i++) {
		statements.push(
			`CREATE TABLE "a_table_with_a_long_name_${i}" ("id" text PRIMARY KEY NOT NULL, "value" text NOT NULL, "other" text NOT NULL);`,
		);
	}
	const payload = statements.join('\n') + '\n';
	expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(250_000);

	const tempDir = mkdtempSync(join(tmpdir(), 'drizzle-export-pipe-'));
	const scriptPath = join(tempDir, 'emit.ts');
	const utilsUrl = pathToFileURL(resolve('src/cli/utils.ts')).href;
	const payloadPath = join(tempDir, 'payload.sql');
	writeFileSync(payloadPath, payload, 'utf8');
	writeFileSync(
		scriptPath,
		[
			`import { readFileSync } from 'node:fs';`,
			`import { writeStream } from ${JSON.stringify(utilsUrl)};`,
			`void (async () => {`,
			`	const data = readFileSync(${JSON.stringify(payloadPath)}, 'utf8');`,
			`	await writeStream(process.stdout, data);`,
			`	process.exit(0);`,
			`})();`,
		].join('\n'),
		'utf8',
	);

	try {
		const tsxCli = resolve('node_modules/tsx/dist/cli.mjs');
		const child = spawn(process.execPath, [tsxCli, scriptPath], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		child.stdout.pause();
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

		const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
			child.on('error', rejectExit);
			setTimeout(() => {
				child.stdout.resume();
			}, 250);
			child.on('close', (code) => resolveExit(code));
		});

		const stderr = Buffer.concat(stderrChunks).toString('utf8');
		expect(stderr).toBe('');
		expect(exitCode).toBe(0);

		const received = Buffer.concat(stdoutChunks).toString('utf8');
		expect(received.length).toBe(payload.length);
		expect(received).toContain('a_table_with_a_long_name_0');
		expect(received).toContain('a_table_with_a_long_name_2099');
		expect(received).toBe(payload);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}, 20_000);
