#!/usr/bin/env python3
import subprocess, re, os, shutil, json
from PIL import Image, ImageDraw, ImageFont

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.environ.get("OUT_DIR", os.path.abspath(os.path.join(SCRIPT_DIR, "..")))
WORKDIR = os.environ.get("WORKDIR", os.path.join(SCRIPT_DIR, "work"))
REPOS_DIR = os.environ.get("REPOS_DIR", os.path.join(WORKDIR, "repos"))
SCANNER_CLI = os.environ.get("SCANNER_CLI", os.path.join(WORKDIR, "sovereign-mcp-auditor", "out", "cli.js"))
FRAMES_DIR = os.path.join(WORKDIR, "frames")

W, H = 1200, 640
FS = 17
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", FS)
fontb = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", FS)
CW = font.getlength("M")
LH = 27
BG = (13, 17, 23)
FG = (201, 209, 217)
DIM = (125, 133, 144)
RED = (255, 123, 114)
ORG = (255, 166, 87)
GRN = (63, 185, 80)
YEL = (210, 153, 34)
BLU = (121, 192, 255)
BAR = (22, 27, 34)

def scan(d):
    r = subprocess.run(["node", SCANNER_CLI, "scan", "--no-global", "--workspace", d], capture_output=True, text=True, cwd=REPOS_DIR)
    t = r.stdout.replace(REPOS_DIR + "/", "./")
    lines = t.split("\n")
    i = [k for k, l in enumerate(lines) if l.startswith("Servers (")][0]
    keep = ["Sovereign MCP Auditor: static scan (read-only)", ""] + lines[i:]
    return [l for l in keep]

scenes = []
for d in ["chrome-devtools-mcp", "mcp-server-kubernetes", "mcp-server-docker"]:
    cmd = "sovereign-mcp-auditor scan --no-global --workspace ./" + d
    out = [l.rstrip() for l in scan(d)]
    while out and out[-1] == "":
        out.pop()
    scenes.append((cmd, out))

with open(os.path.join(OUT_DIR, "results.json")) as fh:
    res = json.load(fh)
# Per-server records live in the parts named by serverParts (see gen-results.js).
res["servers"] = []
for part in res["serverParts"]:
    with open(os.path.join(OUT_DIR, part)) as fh:
        res["servers"].extend(json.load(fh)["servers"])
A = res["aggregate"]
S = res["servers"]
crit_high = sum(1 for s in S if s["productionOnly"]["critical"] + s["productionOnly"]["high"] > 0)
none = sum(1 for s in S if s["productionOnly"]["critical"] + s["productionOnly"]["high"] == 0)

final = [
    ("t", "Audited " + str(A["serversAudited"]) + " popular public MCP servers"),
    ("d", format(A["filesScanned"], ",") + " source files, one scanner, no sampling"),
    ("", ""),
    ("r", str(A["productionOnly"]["critical"]) + " critical and " + str(A["productionOnly"]["high"]) + " high findings in production code"),
    ("o", str(crit_high) + " servers have at least one critical or high finding"),
    ("g", str(none) + " servers have none"),
    ("", ""),
    ("d", "Static pattern matching. A finding is a line worth reading,"),
    ("d", "not proof of an exploit. Full data and method:"),
    ("b", "github.com/ShatteredSovereign/sovereign-mcp-auditor"),
]

def color(line):
    if "[CRITICAL]" in line: return RED
    if "[HIGH]" in line: return ORG
    if "[MEDIUM]" in line: return YEL
    if "[clean]" in line: return GRN
    return None

def draw_line(dr, y, text, base=FG):
    x = 30
    m = re.match(r"^(\s*)(\[[A-Za-z]+\])(.*)$", text)
    if m:
        c = color(text) or base
        dr.text((x, y), m.group(1), font=font, fill=base); x += CW * len(m.group(1))
        dr.text((x, y), m.group(2), font=fontb, fill=c); x += CW * len(m.group(2))
        dr.text((x, y), m.group(3), font=fontb, fill=FG); return
    m = re.match(r"^(\s+- )(critical|high|medium)( \S+ )(\S+)(.*)$", text)
    if m:
        c = {"critical": RED, "high": ORG, "medium": YEL}[m.group(2)]
        for part, col, f in [(m.group(1), DIM, font), (m.group(2), c, fontb), (m.group(3), BLU, font), (m.group(4), FG, font), (m.group(5), DIM, font)]:
            dr.text((x, y), part, font=f, fill=col); x += CW * len(part)
        return
    if text.startswith("Summary:"):
        dr.text((x, y), text, font=fontb, fill=FG); return
    if text.startswith("Pattern matching") or "runs:" in text or "Scanned" in text or "...and" in text:
        dr.text((x, y), text, font=font, fill=DIM if "Scanned" not in text else FG); return
    if text.startswith("$ "):
        dr.text((x, y), "$ ", font=fontb, fill=GRN); dr.text((x + CW * 2, y), text[2:], font=font, fill=FG); return
    dr.text((x, y), text, font=font, fill=base)

def frame(lines, cursor=None):
    im = Image.new("RGB", (W, H), BG); dr = ImageDraw.Draw(im)
    dr.rectangle([0, 0, W, 38], fill=BAR)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        dr.ellipse([16 + i * 24, 12, 30 + i * 24, 26], fill=c)
    dr.text((W / 2 - 170, 9), "sovereign-mcp-auditor  ~/mcp-audit", font=font, fill=DIM)
    y = 54
    for l in lines:
        if len(l) > 109: l = l[:106] + "..."
        draw_line(dr, y, l); y += LH
    if cursor is not None:
        dr.rectangle([30 + CW * cursor[0], 54 + LH * cursor[1] + 2, 30 + CW * cursor[0] + CW * 0.9, 54 + LH * cursor[1] + LH - 2], fill=FG)
    return im

def final_frame(n):
    im = Image.new("RGB", (W, H), BG); dr = ImageDraw.Draw(im)
    dr.rectangle([0, 0, W, 38], fill=BAR)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        dr.ellipse([16 + i * 24, 12, 30 + i * 24, 26], fill=c)
    dr.text((W / 2 - 170, 9), "sovereign-mcp-auditor  ~/mcp-audit", font=font, fill=DIM)
    y = 120
    cmap = {"t": (FG, fontb), "d": (DIM, font), "r": (RED, fontb), "o": (ORG, fontb), "g": (GRN, fontb), "b": (BLU, fontb), "": (FG, font)}
    for k, (kind, text) in enumerate(final):
        if k >= n: break
        col, f = cmap[kind]; dr.text((60, y), text, font=f, fill=col); y += LH + 8
    return im

shutil.rmtree(FRAMES_DIR, ignore_errors=True)
os.makedirs(FRAMES_DIR, exist_ok=True)
FPS = 10
idx = 0

def emit(im, secs):
    global idx
    for _ in range(max(1, int(round(secs * FPS)))):
        im.save(os.path.join(FRAMES_DIR, "f%05d.png" % idx))
        idx += 1

for cmd, out in scenes:
    full = "$ " + cmd
    emit(frame([""], cursor=(0, 0)), 0.4)
    for k in range(0, len(full) + 1, 3):
        emit(frame([full[:k]], cursor=(k, 0)), 0.06)
    emit(frame([full], cursor=(len(full), 0)), 0.5)
    shown = [full, ""]
    for l in out:
        shown.append(l)
        emit(frame(shown[-21:]), 0.16 if l.strip() else 0.05)
    emit(frame(shown[-21:]), 3.0)

for n in range(1, len(final) + 1):
    emit(final_frame(n), 0.45)
emit(final_frame(len(final)), 3.5)

pal = os.path.join(WORKDIR, "pal.png")
gif_out = os.path.join(OUT_DIR, "demo.gif")
subprocess.run(["ffmpeg", "-y", "-framerate", str(FPS), "-i", os.path.join(FRAMES_DIR, "f%05d.png"), "-vf", "palettegen=stats_mode=diff", pal], check=True)
subprocess.run(["ffmpeg", "-y", "-framerate", str(FPS), "-i", os.path.join(FRAMES_DIR, "f%05d.png"), "-i", pal, "-lavfi", "paletteuse=dither=bayer:bayer_scale=3", gif_out], check=True)
print("Generated", gif_out, "frames:", idx, "size:", os.path.getsize(gif_out))
