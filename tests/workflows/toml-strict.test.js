import { expect, test } from 'bun:test';
import { parseTomlStrict } from '../../skills/axstack/scripts/toml-strict.js';

const truncatedHeaders = {
  'final newline': '[mcp_servers.broken\n',
  'no final newline': '[mcp_servers.broken',
  'earlier settings and profile': 'model = "x"\n[profiles.a]\nk = 1\n[mcp_servers.broken\n',
  'earlier tui table': '[tui]\ntheme = "dark"\n[mcp_servers.broken\n',
  'truncated tui table': 'model = "x"\n[tui\n',
  'one array table closer': '[[array.of.tables]\n',
  'bracket in a quoted key': '["a]"\n',
  'bracket in a trailing comment': '[broken # ]\n',
  'trailing text': '[table] extra\n',
  'earlier multiline values': [
    'x = [\n  [1],\n]',
    'y = """\n[inside string\n"""',
    "z = '''\n[inside string\n'''",
    '  [broken',
  ].join('\n'),
};

for (const [name, text] of Object.entries(truncatedHeaders)) {
  test(`reject malformed table header with ${name}`, () => {
    expect(() => parseTomlStrict(text)).toThrow();
  });
}

const valid = {
  'multiline array': 'x = [\n  [1, 2],\n  [\n    [3], # ]\n  ],\n]\n[table]\ny = 1',
  'multiline basic string': [
    'x = """',
    '[inside string',
    String.raw`\"""`,
    '[still inside string',
    '"""',
    '[table]',
  ].join('\n'),
  'multiline literal string': "x = '''\n[inside string\n'''\n[table]",
  'inline table and array of tables': 'x = { y = ["]", "["] }\n[[array.of.tables]] # comment [\nz = 1',
  'quoted and dotted keys with CRLF': '["a.b"]\r\n\t[ \'x\' . "a]#b" ]\t# comment\r\n[ \'x\' ]\r\nz = 1',
};

for (const [name, text] of Object.entries(valid)) {
  test(`accept ${name} with Bun parsing semantics`, () => {
    expect(parseTomlStrict(text)).toEqual(Bun.TOML.parse(text));
  });
}
