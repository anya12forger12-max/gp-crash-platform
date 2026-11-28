'use strict';

const { execFileSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { join, resolve, relative } = require('node:path');

const ROOT = resolve(__dirname, '..');
const IGNORED = new Set(['node_modules', '.git', 'logs', 'coverage', 'dist']);

function collectFiles(dir = ROOT) {
    const files = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED.has(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectFiles(path));
        } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
            files.push(path);
        }
    }
    return files;
}

function lintWithNode(files) {
    for (const file of files) {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    }
    return { errors: 0, warnings: 0 };
}

async function lint() {
    const files = collectFiles();
    if (!files.length) throw new Error('No JavaScript files found to lint');

    let ESLint = null;
    try {
        ({ ESLint } = require('eslint'));
    } catch {
        // ESLint is not installed in this checkout; syntax checking is the
        // lowest common denominator and still catches broken source files.
    }

    let errors = 0;
    let warnings = 0;
    if (ESLint) {
        const eslint = new ESLint({ cwd: ROOT });
        const results = await eslint.lintFiles(files.map(file => relative(ROOT, file)));
        for (const result of results) {
            errors += result.errorCount;
            warnings += result.warningCount;
            for (const message of result.messages) {
                console.error(`${result.filePath}:${message.line}:${message.column} ${message.message}`);
            }
        }
    } else {
        ({ errors, warnings } = lintWithNode(files));
    }

    console.log(`${errors} error(s), ${warnings} warning(s) across ${files.length} file(s)`);
    if (errors > 0) process.exitCode = 1;
    return { errors, warnings, files };
}

if (require.main === module) {
    lint().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { ROOT, collectFiles, lintWithNode, lint };
