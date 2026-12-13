"""Contrato dos SDKs gerados com daemon, sandbox e banco temporários no Linux.

Execute depois de cargo build -p av. Requer Python 3, Node 22.18+ e bubblewrap.
"""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

ROOT = Path(__file__).resolve().parents[1]
AV = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve() / "debug/av"
# Mesmo contrato em cada linguagem. O valor da credencial não sai do processo.
CASES = {
    "rust": ("src/main.rs", "    fn initialize(", '''
    fn extension(&self, ctx: &Context, method: &str, p: &Value) -> Option<Result<Value, Error>> {
        match method {
            "ui/render" => Some(Ok(json!({"blocks":[{"type":"markdown","text":p["interaction"]["values"]["title"]}]}))),
            "ui/action" => Some(ctx.read_file(p["id"].as_str()?, "README.md").map(|v| json!({
                "text":v["text"],"fields":{"ref":(ctx.credential("demo").as_deref()==Some("fixture")).to_string()}
            }))),
            "hook" => Some(Ok(json!({"allow":false,"reason":"vetado-e2e"}))),
            "work_items/list" => Some(Ok(if p["cursor"] == "next" {
                json!({"items":[{"id":"B","title":"B"}]})
            } else { json!({"items":[{"id":"A","title":"A"}],"next_cursor":"next"}) })),
            "work_items/create" | "work_items/update" => Some(Ok(json!({"item":{"id":"ITEM-3","title":p["title"]}}))),
            _ => None,
        }
    }
'''),
    "ts": ("main.ts", "  initialize(", '''
  async extension(ctx, method, p) {
    if (method === "hook") return { allow: false, reason: "vetado-e2e" };
    if (method === "work_items/list") return p.cursor === "next"
      ? {items:[{id:"B",title:"B"}]} : {items:[{id:"A",title:"A"}],next_cursor:"next"};
    if (method === "work_items/create" || method === "work_items/update") return {item: {id: "ITEM-3", title:p.title}};
    if (method === "ui/render") return {blocks:[{type:"markdown", text:p.interaction.values.title}]};
    if (method === "ui/action") {
      const result = await ctx.readFile(String(p.id), "README.md") as {text:string};
      return { text: result.text, fields: {ref:String(ctx.credential("demo") === "fixture")} };
    }
  },
'''),
    "python": ("main.py", "    def initialize(", '''
    def extension(self, ctx, method, p):
        if method == "hook":
            return {"allow":False, "reason":"vetado-e2e"}
        if method == "work_items/list":
            if p.get("cursor") == "next":
                return {"items":[{"id":"B","title":"B"}]}
            return {"items":[{"id":"A","title":"A"}],"next_cursor":"next"}
        if method in ("work_items/create", "work_items/update"):
            return {"item":{"id":"ITEM-3","title":p["title"]}}
        if method == "ui/render":
            return {"blocks":[{"type":"markdown","text":p["interaction"]["values"]["title"]}]}
        if method == "ui/action":
            data = ctx.read_file(p["id"], "README.md")
            return {"text":data["text"], "fields":{"ref":str(ctx.credential("demo") == "fixture").lower()}}
        return NotImplemented
'''),
}


def exercise(tmp, env, api, lang, project, folder):
    def cli(*args):
        return subprocess.run([AV, "plugin", *args], cwd=tmp, env=env, timeout=45,
                              check=True, stdout=subprocess.PIPE, text=True).stdout

    name = "contract-" + lang
    source = tmp / name
    cli("new", name, "--lang", lang, "--contributes", "tools,work-items")
    if lang == "python":
        # O modelo de ferramentas pede tasks:read. Para testar o dev sem permissões,
        # remova o escopo antes da primeira aprovação.
        manifest = source / "plugin.toml"
        manifest.write_text(manifest.read_text().replace('"tasks:read"', ""))
    file, anchor, implementation = CASES[lang]
    code = (source / file).read_text()
    assert anchor in code
    (source / file).write_text(code.replace(anchor, implementation + anchor, 1))
    if lang == "rust":
        subprocess.run(["cargo", "build", "--offline"], cwd=source, check=True, timeout=180,
                       env={**os.environ, "CARGO_TARGET_DIR": str(source / "target")})
        shutil.copy2(source / "target/debug/plugin", source / "bin/plugin")
    cli("validate", source)
    cli("check", source, "--run")
    cli("install", source)
    cli("enable", name, "--yes")
    policy = {
        "only_listed_projects": True,
        "projects": {project: {"enabled": True, "read_files": ["README.md"],
                               "credentials": {"demo": {"from": "env", "var": "PLUGIN_DEMO"}}}},
        "actions": [{"id": project, "location": "palette", "label": "Ler"},
                    {"id":"panel","location":"screen","label":"Painel"}],
        "hooks": ["before_submit"],
    }
    config = tmp / "policy.json"
    config.write_text(json.dumps(policy))
    cli("extensions", name, "--apply", config, "--yes")
    base = "/plugins/" + name
    assert api(base + "/actions/" + project, {}) == {"text":"local", "fields":{"ref":"true"}}
    render = api(base + "/actions/panel", {"screen":True,"interaction":{"id":"form","values":{"title":"**OK**"}}})
    assert render["blocks"] == [{"type":"markdown","text":"**OK**"}]
    diag = api(base + "/diagnostics")
    assert diag["protocol"]["version"] == "1.1"
    assert sorted(diag["protocol"]["capabilities"]) == ["event_ack","schedule_ack","ui_blocks"]
    assert diag["methods"]["ui/action"]["count"] == 1 and diag["usage"]["rss_bytes"] > 0
    item = api(base + "/projects/" + project + "/items", {"title":"Contrato"})
    assert item["id"] == "ITEM-3"
    edited = api(base + "/projects/" + project + "/items", {"id":"ITEM-3", "title":"Editado"})
    assert edited["id"] == "ITEM-3" and edited["title"] == "Editado"
    pages = api(f"/projects/{project}/work-items?provider={name}&refresh=true")
    assert [v["id"] for v in pages] == ["A","B"], pages
    try:
        api("/tasks", {"agent":"claude_code","cwd":str(folder),"prompt":"teste"})
    except HTTPError as err:
        assert err.code in (400, 403) and b"vetado-e2e" in err.read()
    else:
        raise AssertionError("o veto não interrompeu o envio")
    cli("restart", name)
    assert api(base + "/actions/" + project, {})["text"] == "local"
    cli("extensions", name, "--revoke", "--yes")
    assert not json.loads(cli("extensions", name))["actions"]
    # Uma atualização nunca herda a autorização anterior. Nem uma aprovação com hash obsoleto deve valer.
    cli("extensions", name, "--apply", config, "--yes")
    entry = next(p for p in api("/plugins") if p["id"] == name)
    (tmp / "plugins" / name / "novo.txt").write_text("mudou")
    changed = next(p for p in api("/plugins") if p["id"] == name)
    assert changed["status"] == "needs_approval" and changed["changes"] == ["digest"]
    manifest = entry["manifest"]
    try:
        api(base + "/enable", {**manifest["permissions"], "command": manifest["command"], "digest":entry["digest"]})
    except HTTPError as err:
        assert err.code == 409
    else:
        raise AssertionError("o daemon aceitou um resumo antigo")
    cli("enable", name, "--yes")
    assert not json.loads(cli("extensions", name))["projects"]
    if lang == "python":
        # O seguidor já está aberto quando o dev copia uma nova versão sem privilégios.
        installed = tmp / "plugins" / name
        with tempfile.TemporaryFile() as log, tempfile.TemporaryFile() as progress:
            follow = subprocess.Popen([AV, "plugin", "logs", name, "-f"], cwd=tmp, env=env, stdout=log)
            dev = subprocess.Popen([AV, "plugin", "dev", source], cwd=tmp, env=env, stderr=progress, stdout=subprocess.DEVNULL)
            def wait_for(condition):
                for _ in range(150):
                    assert dev.poll() is None and follow.poll() is None
                    if condition():
                        return
                    time.sleep(.1)
                raise TimeoutError("dev ou logs -f não recebeu a atualização")
            def restarts():
                return os.pread(progress.fileno(), 100000, 0).count(b"reiniciado")
            try:
                wait_for(lambda: restarts() >= 1 and log.tell() > 0)
                previous = log.tell()
                (source / "sinal.txt").write_text("nova versão")
                wait_for(lambda: restarts() >= 2 and log.tell() > previous)
                assert (installed / "sinal.txt").read_text() == "nova versão"
            finally:
                for process in (dev, follow):
                    process.terminate()
                    process.wait(timeout=10)
    cli("disable", name)
    print(lang, "OK", flush=True)


def main(tmp):
    node = subprocess.check_output(["/usr/bin/node", "--version"], text=True).strip()
    if tuple(map(int, node.lstrip("v").split(".")[:2])) < (22, 18):
        raise RuntimeError(f"Node 22.18 ou posterior necessário, encontrado {node}")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:" + str(sock.getsockname()[1])
    env = dict(PATH="/usr/bin:/bin", HOME=str(tmp), AV_ADDR=addr, AV_DB=str(tmp / "db"),
               PLUGIN_DEMO="fixture", AV_CLAUDE_BIN="/usr/bin/false")
    opener = build_opener(ProxyHandler({}))

    def api(path, body=None):
        headers = {"Content-Type":"application/json", "Authorization":"Bearer " + (tmp/"token").read_text().strip()}
        request = Request("http://" + addr + "/api" + path, headers=headers,
                          data=None if body is None else json.dumps(body).encode())
        with opener.open(request, timeout=30) as response:
            return json.load(response)

    daemon = subprocess.Popen([AV, "daemon"], env=env, cwd=tmp)
    try:
        for _ in range(150):
            if daemon.poll() is not None:
                raise RuntimeError("daemon terminou antes de responder")
            try:
                api("/plugins")
                break
            except (FileNotFoundError, URLError):
                time.sleep(.1)
        else:
            raise TimeoutError("daemon não iniciou")
        folder = tmp / "projeto"
        folder.mkdir()
        (folder / "README.md").write_text("local")
        project = api("/projects", {"path":str(folder)})["id"]
        for lang in CASES:
            exercise(tmp, env, api, lang, project, folder)
    finally:
        daemon.terminate()
        daemon.wait(timeout=20)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        main(Path(directory))
