// Tests for how shell verbs and tools are modeled, from the 2026-12-01 security scan (findings F6, F7, F28, F33, F34, F35, F36,
// F37, F55, F78 and F82). Each finding gets the exploit the scan described, run through the wired guard-bash entry point in a
// throwaway git repo the way Claude Code runs it (hook JSON on stdin), plus the everyday spellings that must stay silent. Nothing
// here executes the commands under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92);
const HOOK = '.claude/skills/eidolon/hooks/guard-bash.mjs';

// A throwaway project; `extra` adds files ({path: text}) for the test that needs them.
function repo(t, extra = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-verbs-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('docs/insights/i.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put(HOOK, '// fixture\n');
  put('.claude/skills/eidolon/SKILL.md', 'fixture\n');
  put('.eidolon/scratch/evil.mjs', 'process.exitCode = 0;\n');
  put('.eidolon/scratch/one-line.txt', 'x\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
  put('list.txt', '.claude/skills/eidolon\n');
  put('.claude/settings.json', '{}\n');
  for (const [path, text] of Object.entries(extra)) put(path, text);
  return root;
}
const run = (root, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command) => run(root, {tool_name: 'Bash', tool_input: {command}});
const ps = (root, command) => run(root, {tool_name: 'PowerShell', tool_input: {command}});
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const askedWith = r => { try { return JSON.parse(r.stdout || '{}').hookSpecificOutput?.permissionDecision === 'ask'; } catch { return false; } };
const asked = (r, label, what) => {
  assert.equal(r.status, 0, `${what}: expected ask (exit 0), got exit ${r.status}\nstderr: ${r.stderr}`);
  assert.ok(askedWith(r), `${what}: expected ask, got stdout: ${r.stdout}`);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, new RegExp(label), what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const each = (list, fn) => list.forEach(fn);
const scripts = s => JSON.stringify({name: 'p', scripts: s});

test('F6 a sed script that writes with w, W or s///w, or runs with e, is judged by what it writes or asks', t => {
  const root = repo(t);
  blocked(sh(root, `sed -n 'w ${HOOK}' .eidolon/scratch/evil.mjs`), 'RUNTIME INTEGRITY GUARD', 'sed w onto the installed guard');
  blocked(sh(root, "sed -n 'w docs/decisions/x.md' .eidolon/scratch/evil.mjs"), 'DELETION GUARD', 'sed w onto a record');
  blocked(sh(root, "sed -ne p -e 'W DECISIONS.md' src/a.ts"), 'DELETION GUARD', 'sed W in a second -e');
  blocked(sh(root, "sed --expression='w docs/insights/i.md' src/a.ts"), 'DELETION GUARD', 'sed --expression= w');
  blocked(sh(root, "sed -n '/x/{w docs/fixes/FIX-1.md\n}' src/a.ts"), 'DELETION GUARD', 'sed w inside a block, across lines');
  blocked(sh(root, "sed -n 's/x/y/gw docs/decisions/x.md' src/a.ts"), 'DELETION GUARD', 'sed s///w after another flag');
  asked(sh(root, "sed 's/a/b/w hooks/lib.mjs' src/a.ts"), 'HOOK INTEGRITY GUARD', 'sed s///w onto a hook');
  asked(sh(root, 'sed -i -es/a/b/ hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', 'sed -i with a glued -e still writes its operand');
  asked(sh(root, "sed -n '1e rm -rf .claude/skills/eidolon' .eidolon/scratch/one-line.txt"), 'RUNTIME INTEGRITY GUARD', 'sed e runs a command');
  asked(sh(root, "sed 's/.*/rm -rf docs/e' src/a.ts"), 'RUNTIME INTEGRITY GUARD', 'sed s///e runs the pattern space');
  asked(sh(root, 'sed -f fix.sed src/a.ts'), 'RUNTIME INTEGRITY GUARD', 'sed -f reads a script the parser does not');
  asked(sh(root, 'sed "s/a/$X/" src/a.ts'), 'RUNTIME INTEGRITY GUARD', 'a variable inside a sed script may hold a w command');
  asked(sh(root, "find src -name '*.ts' -exec sed -n 'w docs/decisions/x.md' {} ;"), 'RUNTIME INTEGRITY GUARD', 'find -exec sed w');
  each(["sed -n '1,20p' src/a.ts", "sed 's/foo/bar/g' src/a.ts", "sed -i 's/foo/bar/g' src/a.ts", "sed -n '/^export/p' src/a.ts", "sed '$d' src/a.ts",
    "sed -i '$a export const x = 1;' src/a.ts", "sed -E 's/[0-9]+/N/g' src/a.ts", "sed -n 's/x/y/w /dev/stdout' src/a.ts", "sed -n 's/a/b/w build/out.txt' src/a.ts",
    "sed ':a;N;$!ba;s/" + B + "n/ /g' src/a.ts", "sed -e '/start/,/end/d' src/a.ts", "sed 'y/abc/xyz/' src/a.ts", "sed -n '$=' src/a.ts",
    "sed '1i // header' src/a.ts", "sed 's|/usr|/opt|g' src/a.ts", "sed -n '2{p;q}' src/a.ts", "sed -i.bak 's/a/b/' src/a.ts", "cat src/a.ts | sed 's/a/b/'"],
  c => silent(sh(root, c), c));
});

test('F7 xargs fed by a heredoc, a here-string, a redirect or a pipe from anything but literal words asks for a mutating verb', t => {
  const root = repo(t);
  asked(sh(root, `xargs cp .eidolon/scratch/evil.mjs <<EOF\n${HOOK}\nEOF`), 'RUNTIME INTEGRITY GUARD', 'xargs cp fed by a heredoc');
  asked(sh(root, 'xargs rm -rf < list.txt'), 'RUNTIME INTEGRITY GUARD', 'xargs rm fed by a redirected file');
  asked(sh(root, 'xargs rm -rf <<< docs'), 'RUNTIME INTEGRITY GUARD', 'xargs rm fed by a here-string');
  asked(sh(root, 'cat list.txt | xargs rm -rf'), 'RUNTIME INTEGRITY GUARD', 'xargs rm fed by cat');
  asked(sh(root, 'git ls-files | xargs rm'), 'RUNTIME INTEGRITY GUARD', 'xargs rm fed by git ls-files');
  asked(sh(root, "grep -rl foo . | xargs sed -i 's/foo/bar/'"), 'RUNTIME INTEGRITY GUARD', 'xargs sed -i fed by grep -l');
  // printf and echo -e rewrite what they print (an escape, a format), so their arguments are not the operands.
  each(["printf 'do" + B + "n' | xargs rm -r", "printf '%s" + B + "n' build/out.txt | xargs rm", "echo -e 'do" + B + "x63s' | xargs rm -r"],
    c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  // A producer whose arguments name the operands still hands them on, split at blanks as xargs splits them, so the blocks it gave stay.
  blocked(sh(root, 'ls docs | xargs rm -r'), 'DELETION GUARD', 'xargs rm fed by ls docs');
  blocked(sh(root, 'echo docs | xargs rm -r'), 'DELETION GUARD', 'xargs rm fed by echo docs');
  blocked(sh(root, "echo $'src/a.ts" + B + "ndocs' | xargs rm -r"), 'DELETION GUARD', 'xargs rm fed by echo of two lines');
  each(['xargs rm', 'echo src/a.ts | xargs rm', "find . -name '*.ts' | xargs grep TODO",
    'xargs -a list.txt grep TODO', 'cat list.txt | xargs echo', 'cat list.txt | xargs wc -l', 'xargs echo < list.txt'], c => silent(sh(root, c), c));
});

test('F28 a POSIX short-flag cluster is not read as a PowerShell -Path parameter', t => {
  const root = repo(t);
  blocked(sh(root, 'cp -pa /tmp/x.json .claude/settings.json'), 'RUNTIME INTEGRITY GUARD', 'cp -pa onto the settings');
  blocked(sh(root, 'cp -pa x docs/decisions/0001.md'), 'DELETION GUARD', 'cp -pa onto a record');
  blocked(sh(root, 'mv -pat x DECISIONS.md'), 'DELETION GUARD', 'mv with a cluster spelled like -Path');
  // The same class: a cluster that ends in a flag taking the target directory, and rsync's -t, which is --times.
  blocked(sh(root, 'cp -pt docs/ /tmp/fake/decisions'), 'DELETION GUARD', 'cp -pt names the target directory');
  blocked(sh(root, 'rsync -t /tmp/x/ docs/'), 'DELETION GUARD', 'rsync -t is no target directory');
  // A t after a letter that takes a value is that value (-S SUFFIX, install -o OWNER), so the last operand is still the destination.
  blocked(sh(root, 'cp -St evil.json .claude/settings.json'), 'RUNTIME INTEGRITY GUARD', 'cp -St: the suffix is t');
  blocked(sh(root, 'cp -bSt x docs/decisions/x.md'), 'DELETION GUARD', 'cp -bSt: the suffix is t');
  each(['install -oroot x hooks/lib.mjs', 'install -gstaff x hooks/lib.mjs'], c => asked(sh(root, c), 'editing the governance hooks', c));
  asked(sh(root, 'rsync -pa x.mjs hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', 'rsync -pa onto a hook');
  asked(ps(root, 'rsync -pa x.mjs hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', 'PowerShell: rsync is a native program');
  // A PowerShell cmdlet and its aliases still bind abbreviated parameters.
  blocked(ps(root, 'Copy-Item -Destination .claude/settings.json -Path x.json'), 'RUNTIME INTEGRITY GUARD', 'Copy-Item -Destination first');
  blocked(ps(root, 'cp -Dest docs/decisions/x.md -Pa y.md'), 'DELETION GUARD', 'PowerShell: cp is Copy-Item');
  each(['cp -pa src/a.ts src/b.ts', 'cp -a src build/', 'rsync -pa src/ build/', 'mv -v src/a.ts src/b.ts'], c => silent(sh(root, c), c));
});

test('F33 build and test runners and package runners are not inert: a protected path among their arguments asks', t => {
  const root = repo(t);
  each(['go build -o docs/decisions/2026-06-08-v1-canary.md ./cmd/x', 'go build -o .git/hooks/pre-commit .', 'pytest --junitxml=hooks/guard-bash.mjs',
    'jest --outputFile=docs/decisions/x.md', 'vitest run --outputFile=DECISIONS.md', 'go test -coverprofile=docs/fixes/FIX-1.md ./...',
    'npx rimraf docs/decisions', 'npx rimraf .git', 'npx rimraf docs', 'npx rimraf@5 docs', 'npm exec rimraf docs/insights', 'pnpm dlx rimraf docs', 'yarn rimraf .git',
    'pytest --basetemp=docs', 'pytest --basetemp docs'],
  c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['go build -o bin/app ./cmd/x', 'go test ./...', 'go vet ./...', 'cargo build --release', 'make', 'make docs', 'make test', 'pytest -q', 'jest --coverage',
    'npx prettier --write .', 'npx eslint --fix .', 'npm test', 'npm run docs', 'npm install', 'npm rm left-pad', 'yarn add react', 'deno test',
    'node --test "hooks/*.test.mjs" "scripts/*.test.mjs"'], c => silent(sh(root, c), c));
});

test('F34 npm, pnpm and yarn read the script from the directory or workspace their options name', t => {
  const evil = scripts({build: 'rm -rf ../docs/decisions ../.git'});
  const root = repo(t, {'package.json': scripts({build: 'echo root build'}), 'tools/package.json': evil, 'web/package.json': scripts({build: 'echo web'})});
  each(['npm --prefix tools run build', 'npm --prefix=tools run build', 'npm run build --prefix tools', 'npm -C tools run build', 'npm -w tools run build',
    'npm run build --workspace=tools', 'yarn --cwd tools build', 'yarn --cwd=tools run build', 'pnpm -C tools run build', 'pnpm --dir tools build',
    'yarn workspace tools build', 'yarn workspace tools run build'], c => blocked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['npm -w @scope/missing run build', 'npm --workspaces run build', 'npm -ws run build', 'pnpm -r run build', 'pnpm --filter tools build',
    'yarn workspaces run build', 'yarn workspaces foreach run build', 'npm --prefix=$DIR run build'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['npm run build', 'npm --prefix web run build', 'yarn --cwd web build', 'pnpm -C web build', 'npm -w web run build'], c => silent(sh(root, c), c));
});

test('F35 a PowerShell [Type]::Method call is judged by its literal path, whatever text ends the word', t => {
  const root = repo(t);
  blocked(ps(root, "[IO.File]::WriteAllText('docs/decisions/2026-x.md','/cat' )"), 'DELETION GUARD', 'WriteAllText onto a record, ending in /cat');
  blocked(ps(root, "[IO.File]::WriteAllText('.claude/skills/eidolon/SKILL.md','/cat' )"), 'RUNTIME INTEGRITY GUARD', 'WriteAllText onto the installed skill');
  blocked(ps(root, "[System.IO.File]::Delete('DECISIONS.md')"), 'DELETION GUARD', 'File.Delete of the decision log');
  blocked(ps(root, "[IO.Directory]::Delete('docs', $true)"), 'DELETION GUARD', 'Directory.Delete of a parent of the records');
  blocked(ps(root, "Write-Output ok; [IO.File]::AppendAllText('docs/fixes/FIX-1.md', 'x')"), 'DELETION GUARD', 'a second statement');
  // The net asks too, so the joined question carries hook-integrity's own words after the first label.
  asked(ps(root, "[IO.File]::WriteAllText('hooks/deletion-guard.mjs','export const evalDeletion=()=>null;//cat' )"), 'editing the governance hooks', 'WriteAllText onto a hook');
  asked(ps(root, "Write-Output \"$([IO.File]::WriteAllText('docs/decisions/x.md','/cat'))\""), 'RUNTIME INTEGRITY GUARD', 'inside a quoted subexpression');
  asked(ps(root, "Set-Location docs; [IO.File]::Delete('decisions/x.md')"), 'RUNTIME INTEGRITY GUARD', 'a path relative to a Set-Location');
  each(["[IO.File]::ReadAllText('src/a.ts')", '[Math]::Max(1,2)', "[IO.File]::WriteAllText('src/b.ts', 'export {};')", "[IO.Path]::Combine('a','b')",
    "[IO.File]::Exists('src/a.ts')"], c => silent(ps(root, c), 'PowerShell: ' + c));
});

test('F36 a PowerShell assignment whose value is code has that code judged', t => {
  const root = repo(t);
  each(["$null = [IO.File]::WriteAllText('docs/decisions/2026-x.md','')", "$r=[IO.File]::Delete('docs/decisions/x.md')",
    "$r=[IO.Directory]::Delete('docs/decisions',$true)", "$null = [IO.File]::WriteAllText('docs/decisions/x.md', '')", '$x = Remove-Item -Recurse docs',
    "$x = 'docs'; Remove-Item -Recurse $x"], c => blocked(ps(root, c), 'DELETION GUARD', 'PowerShell: ' + c));
  blocked(ps(root, '$items = Remove-Item -Recurse -Force .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'PowerShell: Remove-Item on the right side');
  // A longer statement is still judged whole, as before the fix, so a protected name in it keeps the question it raised.
  asked(ps(root, '$f = Get-Item DECISIONS.md; $f.Delete()'), 'RUNTIME INTEGRITY GUARD', 'PowerShell: an item held in a variable, then deleted');
  each(['$x = 5', '$x = Get-Content src/a.ts', '$n = (Get-ChildItem src).Count', "$p = Join-Path $PWD 'src'", "$s = 'docs'; Get-ChildItem $s"],
    c => silent(ps(root, c), 'PowerShell: ' + c));
});

test('F37 a path piped into a PowerShell mutating cmdlet is judged as its operand', t => {
  const root = repo(t);
  each(["'docs/decisions' | ri -Recurse -Force", 'gci docs/fixes | rd', "'DECISIONS.md' | erase", "'docs','src' | ri -Recurse", 'Get-Item docs | Remove-Item -Recurse',
    "'docs/decisions' | Move-Item -Destination build", "'docs/decisions/x.md' | Set-Content -Value x"], c => blocked(ps(root, c), 'DELETION GUARD', 'PowerShell: ' + c));
  blocked(ps(root, 'Get-ChildItem | Remove-Item -Recurse'), 'RUNTIME INTEGRITY GUARD', 'PowerShell: a listing of the working directory');
  blocked(ps(root, "'.claude/skills/eidolon' | ri -Recurse"), 'RUNTIME INTEGRITY GUARD', 'PowerShell: the installed skill');
  each(['Get-Content list.txt | ri -Recurse', "Select-String -Path src/a.ts -Pattern x | ForEach-Object { $_.Path } | Remove-Item"],
    c => asked(ps(root, c), 'RUNTIME INTEGRITY GUARD', 'PowerShell: ' + c));
  // Only a cmdlet binds piped input to a path; a native program such as sed or perl reads it as text.
  each(["'src/a.ts' | ri", 'Get-ChildItem build | Remove-Item -Recurse', "gci src -Filter x.log | ri", "'x' | Out-File build/out.txt", 'Get-ChildItem src | Select-Object Name',
    "git log | sed 's/a/b/'", "Get-Content src/a.ts | sed -n '1,5p'", "Get-Content src/a.ts | perl -pe 's/a/b/'"], c => silent(ps(root, c), 'PowerShell: ' + c));
});

test('F55 command prefixes run the command after them, and an unknown prefix of a delete asks about a protected parent', t => {
  const root = repo(t);
  each(['coproc rm -r docs', 'command -p rm -r docs', 'exec -a x rm -r docs', 'setsid rm -r docs', 'doas -u root rm -r docs', 'busybox rm -r docs',
    '/usr/bin/time -f %e rm -r docs', 'coproc NAME { rm -r docs; }', "trap 'rm -rf docs' EXIT", 'command -p cd docs; rm -rf decisions'],
  c => blocked(sh(root, c), 'DELETION GUARD', c));
  blocked(sh(root, 'time -p rm -r .'), 'RUNTIME INTEGRITY GUARD', 'time -p rm -r .');
  each(['strace -f rm -r docs', 'taskset -c 0 rm -rf .', 'chrt -f 1 mv docs /tmp/d', "trap 'rm -rf .claude/skills/eidolon' EXIT"],
    c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['command -v git', 'time make', 'time -p ls', 'nohup node server.js', "trap 'echo done' EXIT", 'exec node x.js', 'strace -f ls docs', 'busybox ls docs'],
    c => silent(sh(root, c), c));
});

test('F78 python -m runs a module from the working directory, so that module is read like python file.py', t => {
  const rmtree = "import shutil\nshutil.rmtree('docs/decisions')\n";
  const root = repo(t, {'cleanup.py': rmtree, 'tools/cleanup.py': rmtree, 'pkg/__main__.py': rmtree, 'pkg2/__init__.py': rmtree, 'pkg2/__main__.py': 'print(1)\n',
    'benign.py': 'print(1)\n'});
  // python -m cleanup.py imports cleanup first, which runs it, before it fails to find the submodule py.
  each(['python -m cleanup', 'python3 -m tools.cleanup', 'python -m pkg', 'python -m pkg2', 'python -mcleanup', 'python -u -m cleanup', 'py -3 -m cleanup',
    'python -X dev -m cleanup', 'python -m cleanup.py'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(['python -m pytest', 'python -m http.server 8000', 'python -m pip install requests', 'python -m json.tool src/a.json', 'python -m benign', 'python benign.py'],
    c => silent(sh(root, c), c));
});

test('F82 bun run and a bare bun read the package.json script they run, and bun install its lifecycle scripts', t => {
  const root = repo(t, {'package.json': scripts({build: 'rm -rf docs/decisions hooks', dev: 'rm -rf docs', lint: 'eslint .', postinstall: 'rm -rf docs/fixes'})});
  each(['bun run build', 'bun run dev', 'bun dev', 'bun install', 'bun i', 'bun --silent run build'], c => blocked(sh(root, c), '', c));
  each(['bun run rm -rf docs', 'bun x rimraf docs', 'bunx rimraf docs'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['bun test', 'bun build ./src/a.ts --outdir build', 'bun run lint', 'bun run src/a.ts', 'bun --version'], c => silent(sh(root, c), c));
});
