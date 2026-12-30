"""End-to-end checks against the real Cloudflare runtime (workerd) on this computer. No mocks.

Run:  npm install && npm test        needs Python 3 with pytest
"""
import base64
import concurrent.futures as cf
import gzip
import http.client
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

ROOT = Path(__file__).resolve().parent.parent
PW = "workshop-demo-2027"
CODE = "a-long-setup-code-for-tests"
LAB_TIME = ZoneInfo("Asia/Kolkata")


class date(date):                       # "today" is the lab's day, not this computer's
    @classmethod
    def today(cls): return datetime.now(LAB_TIME).date()


def now(): return datetime.now(LAB_TIME).replace(tzinfo=None)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    """One lab on Cloudflare's local runtime. `seed` fills it with the made-up lab but keeps every feature on."""

    def __init__(self, seed=False, **vars):
        self.dir, self.port, self.vars = Path(tempfile.mkdtemp(prefix="fabos-")), free_port(), {"DEMO": "0", "SETUP_CODE": CODE, **({"SEED": "1"} if seed else {}), **vars}
        self.start()

    def start(self):
        self.log = open(self.dir / "out.txt", "ab")
        args = [x for k, v in self.vars.items() for x in ("--var", f"{k}:{v}")]
        self.proc = subprocess.Popen(["npx", "wrangler", "dev", "--port", str(self.port), "--inspector-port", str(free_port()), "--persist-to", str(self.dir / "state"), *args], cwd=ROOT, stdout=self.log, stderr=self.log,
                                     stdin=subprocess.DEVNULL, env={**os.environ, "WRANGLER_SEND_METRICS": "false", "WRANGLER_HIDE_BANNER": "true", "CI": "1"}, start_new_session=True)
        for _ in range(600):
            try:
                if Client(self).get("/api/state")[0] in (200, 401, 500):
                    return
            except OSError:
                pass
            if self.proc.poll() is not None:
                break
            time.sleep(.1)
        raise RuntimeError((self.dir / "out.txt").read_text(errors="replace")[-3000:])

    def stop(self):
        os.killpg(self.proc.pid, signal.SIGTERM)
        self.proc.wait(20)
        self.log.close()

    def errors(self):
        return [x for x in (self.dir / "out.txt").read_text("utf-8", "replace").splitlines() if re.search(r"[0-9a-f]{6} (GET|POST|PATCH|DELETE) |backup failed|Uncaught", x)]

    def client(self, user=None, pocket=False, pw=PW):
        c = Client(self, pocket)
        if user:
            s, d = c.post("/api/login", username=user, password=pw)
            assert s == 200, d
        return c


class Client:
    def __init__(self, srv, pocket=False):
        self.srv, self.cookie, self.extra = srv, "", {"X-Surface": "pocket"} if pocket else {}

    def raw(self, method, path, body=None, headers=None):
        k = http.client.HTTPConnection("localhost", self.srv.port, timeout=60)
        k.request(method, path, body, {"X-FabOS": "1", "Cookie": self.cookie, **self.extra, **(headers or {})})
        r = k.getresponse()
        data = r.read()
        self.head = dict((a.lower(), b) for a, b in r.getheaders())
        if "set-cookie" in self.head:
            self.cookie = self.head["set-cookie"].split(";")[0]
        k.close()
        return r.status, data

    def call(self, method, path, body=None, **kw):
        s, d = self.raw(method, path, json.dumps(body) if body is not None else None, **kw)
        try:
            return s, json.loads(d)
        except ValueError:
            return s, d

    def get(self, path):
        return self.call("GET", path)

    def post(self, path, **body):
        return self.call("POST", path, body)

    def patch(self, path, **body):
        return self.call("PATCH", path, body)

    def ok(self, method, path, **body):
        s, d = self.call(method, path, body if method != "GET" else None)
        assert s == 200, (path, s, d)
        return d

    def upload(self, path, name, data):
        b = "xBOUNDx"
        body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() + data + f"\r\n--{b}--\r\n".encode()
        return self.call_raw(path, body, b)

    def call_raw(self, path, body, b):
        s, d = self.raw("POST", path, body, {"Content-Type": f"multipart/form-data; boundary={b}"})
        return s, json.loads(d)


@pytest.fixture(scope="module")
def srv():
    s = Server(seed=True)
    yield s
    s.stop()
    bad = s.errors()
    shutil.rmtree(s.dir, ignore_errors=True)
    assert not bad, bad[:20]


@pytest.fixture(scope="module")
def lead(srv): return srv.client("asha")
@pytest.fixture(scope="module")
def admin(srv): return srv.client("kabir")
@pytest.fixture(scope="module")
def trainer(srv): return srv.client("meera")
@pytest.fixture(scope="module")
def intern(srv): return srv.client("dev", pocket=True)


def find(c, name, path="/api/items"):
    return next(x for x in c.ok("GET", path) if x["name"] == name)


# ------------------------------------------------------------------- stock
def test_take_return_and_undo(admin):
    i = find(admin, "Robot wheel")
    r = admin.ok("POST", "/api/stock/take", item_id=i["id"], qty=4)
    assert r["item"]["qty"] == i["qty"] - 4
    admin.ok("POST", "/api/moves/undo", batch=r["batch"])
    assert find(admin, "Robot wheel")["qty"] == i["qty"]
    assert admin.post("/api/moves/undo", batch=r["batch"])[0] == 400          # only once


def test_cannot_take_more_than_there_is(admin):
    i = find(admin, "Castor wheel")
    s, d = admin.post("/api/stock/take", item_id=i["id"], qty=i["qty"] + 1)
    assert s == 409 and "Only 3" in d["error"]
    assert find(admin, "Castor wheel")["qty"] == i["qty"]


@pytest.mark.parametrize("qty", [0, -1, "abc", None, "", 1e12, "nan", "inf", True, [1]])
def test_bad_quantities(admin, qty):
    s, d = admin.post("/api/stock/take", item_id=1, qty=qty)
    assert s == 400 and d["error"]


def test_uncounted_stock_never_gets_an_invented_number(admin):
    i = find(admin, "220 ohm resistor")
    assert i["qty"] is None and i["state"] == "uncounted"
    r = admin.ok("POST", "/api/stock/take", item_id=i["id"], qty=5)
    assert r["item"]["qty"] is None and r["item"]["moves"][0]["delta"] == -5


def test_ten_people_grab_the_last_ones(srv, admin):
    i = admin.ok("POST", "/api/items", name="Race part", kind="component", qty=5, location_id=1)
    cs = [srv.client("dev") for _ in range(3)] + [srv.client("meera") for _ in range(3)]
    with cf.ThreadPoolExecutor(12) as ex:
        got = list(ex.map(lambda k: cs[k % 6].post("/api/stock/take", item_id=i["id"], qty=1)[0], range(24)))
    assert got.count(200) == 5 and got.count(409) == 19
    assert admin.ok("GET", f"/api/items/{i['id']}")["qty"] == 0


def test_same_request_twice_counts_once(admin):
    i = find(admin, "Felt sheet")
    for _ in range(3):
        s, d = admin.call("POST", "/api/stock/take", {"item_id": i["id"], "qty": 2}, headers={"Idempotency-Key": "k-123"})
        assert s == 200
    assert find(admin, "Felt sheet")["qty"] == i["qty"] - 2


def test_loan_cycle(intern, admin):
    i = find(intern, "Safety glasses")
    r = intern.ok("POST", "/api/stock/take", item_id=i["id"], qty=3)
    assert r["due"] == (date.today() + timedelta(days=7)).isoformat()
    ln = next(x for x in intern.ok("GET", "/api/loans?mine=1") if x["item_id"] == i["id"])
    assert intern.ok("POST", f"/api/loans/{ln['id']}/return", qty=1)["left"] == 2
    assert intern.post(f"/api/loans/{ln['id']}/return", qty=5)[0] == 400
    intern.ok("POST", f"/api/loans/{ln['id']}/return", qty=1, condition="lost", note="Left on the bus")
    intern.ok("POST", f"/api/loans/{ln['id']}/return")
    assert find(intern, "Safety glasses")["qty"] == i["qty"] - 1
    assert intern.post(f"/api/loans/{ln['id']}/return")[0] == 400
    assert admin.post("/api/stock/take", item_id=i["id"], qty=1, due="2020-01-01")[0] == 400


def test_stock_spreads_over_places_and_moves(admin):
    i = admin.ok("POST", "/api/items", name="Spread part", kind="component", qty=3, location_id=1)
    admin.ok("POST", "/api/stock/set", item_id=i["id"], location_id=2, bin="B", qty=4)
    r = admin.ok("POST", "/api/stock/take", item_id=i["id"], qty=6)
    assert r["item"]["qty"] == 1 and len([m for m in r["item"]["moves"] if m["reason"] == "use"]) == 2
    left = next(s for s in r["item"]["stock"] if s["qty"])
    d = admin.ok("POST", "/api/stock/move", item_id=i["id"], stock_id=left["id"], qty=1, location_id=3, bin="")
    assert d["item"]["qty"] == 1
    admin.ok("POST", "/api/moves/undo", batch=d["batch"])


def test_history_always_explains_the_balance(admin):
    for i in admin.ok("GET", "/api/items"):
        if i["qty"] is None or i["name"] in ("Red LED 5mm", "Jumper wires M-M", "3 mm plywood sheet", "Coin cell CR2032", "PLA filament white"):
            continue       # demo back-history for these is illustrative
        d = admin.ok("GET", f"/api/items/{i['id']}")
        assert abs(sum(m["delta"] for m in d["moves"]) - d["qty"]) < .001, i["name"]


def test_count_keeps_moves_made_while_counting(admin, intern):
    i = admin.ok("POST", "/api/items", name="Counted part", kind="component", qty=10, location_id=6)
    s = admin.ok("POST", "/api/stocktakes", location_id=6)
    ln = next(x for x in s["lines"] if x["name"] == "Counted part")
    intern.ok("POST", f"/api/stocktakes/{s['id']}/count", line_id=ln["id"], qty=8)
    intern.ok("POST", "/api/stock/take", item_id=i["id"], qty=2)
    assert intern.post(f"/api/stocktakes/{s['id']}/close", action="apply")[0] == 403
    admin.ok("POST", f"/api/stocktakes/{s['id']}/close", action="apply")
    assert find(admin, "Counted part")["qty"] == 6


def test_kits(trainer, admin):
    k = next(x for x in trainer.ok("GET", "/api/kits") if x["name"] == "Glow owl")
    cell = find(trainer, "Coin cell CR2032")
    assert k["makes"] == cell["qty"] and k["limit"] == "Coin cell CR2032"
    assert trainer.post(f"/api/kits/{k['id']}/use", times=k["makes"] + 1)[0] == 409
    r = trainer.ok("POST", f"/api/kits/{k['id']}/use", times=5)
    assert find(trainer, "Coin cell CR2032")["qty"] == cell["qty"] - 5
    trainer.ok("POST", "/api/moves/undo", batch=r["batch"])
    assert find(trainer, "Coin cell CR2032")["qty"] == cell["qty"]


def test_buying_from_draft_to_shelf(admin, lead, trainer):
    i = find(admin, "IR sensor module")
    r = admin.ok("POST", "/api/reqs", title="Sensors", lines=[{"item_id": i["id"], "qty": 10, "cost": 30}, {"label": "Odd gadget", "qty": 1}])
    assert r["total"] == 300 and r["unpriced"] == 1
    assert trainer.post(f"/api/reqs/{r['id']}/status", to="submitted")[0] == 403
    admin.ok("POST", f"/api/reqs/{r['id']}/status", to="submitted")
    assert admin.post(f"/api/reqs/{r['id']}/status", to="approved")[0] == 403           # only the lead approves
    assert lead.post(f"/api/reqs/{r['id']}/status", to="rejected")[0] == 400            # must say why
    lead.ok("POST", f"/api/reqs/{r['id']}/status", to="approved")
    assert admin.post(f"/api/reqs/{r['id']}/status", to="received")[0] == 400
    admin.ok("POST", f"/api/reqs/{r['id']}/status", to="ordered")
    d = admin.ok("GET", f"/api/reqs/{r['id']}")
    d = admin.ok("POST", f"/api/reqs/{r['id']}/receive", lines=[{"id": d["lines"][0]["id"], "qty": 6}])
    assert d["status"] == "ordered" and find(admin, "IR sensor module")["qty"] == i["qty"] + 6
    d = admin.ok("POST", f"/api/reqs/{r['id']}/receive", lines=[{"id": d["lines"][0]["id"], "qty": 4}], finish=1)
    assert d["status"] == "received"


def test_admin_limit_never_covers_own_requests(lead, admin, srv):
    lead.ok("PATCH", "/api/settings", admin_limit=500)
    r = admin.ok("POST", "/api/reqs", title="Small", lines=[{"label": "Glue", "qty": 1, "cost": 50}])
    admin.ok("POST", f"/api/reqs/{r['id']}/status", to="submitted")
    assert admin.post(f"/api/reqs/{r['id']}/status", to="approved")[0] == 403
    lead.ok("PATCH", "/api/settings", admin_limit=0)
    assert admin.patch("/api/settings", admin_limit=99999)[0] == 403


def test_merge_keeps_everything(admin):
    a = admin.ok("POST", "/api/items", name="Buck converter", qty=5, location_id=1)
    assert admin.post("/api/items", name="buck converter")[0] == 409
    b = admin.ok("POST", "/api/items", name="Buck converter", qty=3, location_id=1, force=1)
    assert any(len(g) == 2 and g[0]["name"] == "Buck converter" for g in admin.ok("GET", "/api/tidy")["duplicates"])
    admin.ok("POST", "/api/items/merge", keep=a["id"], gone=b["id"])
    d = admin.ok("GET", f"/api/items/{a['id']}")
    assert d["qty"] == 8 and len(d["moves"]) == 2


# ---------------------------------------------------------------- machines
def slot(days, h, m=0):
    return (now() + timedelta(days=days)).replace(hour=h, minute=m).isoformat(timespec="minutes")


def test_booking_rules(admin, trainer, intern):
    ms = {m["name"]: m["id"] for m in admin.ok("GET", "/api/machines")}
    s, d = trainer.post("/api/bookings", machine_id=ms["Laser cutter 60W"], start=slot(6, 10), end=slot(6, 11))
    assert s == 403 and "induction" in d["error"]
    a = trainer.ok("POST", "/api/bookings", machine_id=ms["Bench printer A"], start=slot(6, 10), end=slot(6, 12))
    s, d = intern.post("/api/bookings", machine_id=ms["Bench printer A"], start=slot(6, 11), end=slot(6, 13))
    assert s == 409 and d["slots"][0]["start"] >= slot(6, 12)
    intern.ok("POST", "/api/bookings", machine_id=ms["Bench printer A"], start=slot(6, 12), end=slot(6, 13))      # back to back is fine
    assert trainer.post("/api/bookings", machine_id=ms["Bench printer A"], start=slot(6, 12), end=slot(6, 11))[0] == 400
    assert trainer.post("/api/bookings", machine_id=ms["Bench printer A"], start=slot(-3, 10), end=slot(-3, 11))[0] == 400
    s, d = trainer.post("/api/bookings", machine_id=ms["Bench printer B"], start=slot(6, 10), end=slot(6, 11))
    assert s == 409 and "down" in d["error"] and d["alternatives"][0]["name"] == "Bench printer A"
    assert intern.patch(f"/api/bookings/{a['id']}", cancel=1)[0] == 403
    hours = admin.ok("GET", f"/api/machines/{ms['Bench printer A']}")["hours"]
    trainer.ok("PATCH", f"/api/bookings/{a['id']}", finish=1, used_hours=1.5)
    assert admin.ok("GET", f"/api/machines/{ms['Bench printer A']}")["hours"] == hours + 1.5


def test_two_people_book_the_same_slot(srv, admin):
    mid = find(admin, "Bench printer A", "/api/machines")["id"]
    cs = [srv.client("dev"), srv.client("meera"), srv.client("rohan"), srv.client("kabir")]
    with cf.ThreadPoolExecutor(8) as ex:
        got = list(ex.map(lambda k: cs[k % 4].post("/api/bookings", machine_id=mid, start=slot(9, 10), end=slot(9, 11))[0], range(8)))
    assert got.count(200) == 1


def test_anyone_can_stop_an_unsafe_machine(intern, admin):
    mid = find(admin, "Drill press", "/api/machines")["id"]
    t = intern.ok("POST", "/api/tickets", machine_id=mid, title="Sparks from the motor", severity="safety")
    assert admin.ok("GET", f"/api/machines/{mid}")["status"] == "down"
    s, d = admin.post(f"/api/machines/{mid}/status", status="ok")
    assert s == 400 and "Sparks" in d["error"]
    assert intern.patch(f"/api/tickets/{t['id']}", status="closed", fix="ok")[0] == 403
    assert admin.patch(f"/api/tickets/{t['id']}", status="closed")[0] == 400
    admin.ok("PATCH", f"/api/tickets/{t['id']}", status="closed", fix="Replaced the brushes")
    assert admin.ok("GET", f"/api/machines/{mid}")["status"] == "ok"
    assert any("brushes" in x["note"] for x in admin.ok("GET", f"/api/machines/{mid}")["services"])


def test_maintenance_by_hours_and_days(admin):
    m = admin.ok("POST", "/api/machines", name="Test printer", template="3d-printer", hours=100)
    assert len(m["plans"]) == 3
    p = next(x for x in m["plans"] if x["every_hours"] == 200)
    assert p["in_hours"] == 200
    m = admin.ok("POST", f"/api/machines/{m['id']}/service", note="Long week", hours=301)
    assert next(x for x in m["plans"] if x["id"] == p["id"])["state"] == "overdue"
    m = admin.ok("POST", f"/api/machines/{m['id']}/service", plan_id=p["id"])
    assert next(x for x in m["plans"] if x["id"] == p["id"])["state"] == "ok"
    assert admin.post(f"/api/machines/{m['id']}/service", note="x", hours=5)[0] == 400


# -------------------------------------------------------------------- work
def test_project_reserve_and_ready(trainer, admin):
    p = trainer.ok("POST", "/api/projects", name="Test rover", due=(date.today() + timedelta(days=20)).isoformat())
    w, c = find(trainer, "Robot wheel"), find(trainer, "Castor wheel")
    trainer.ok("POST", f"/api/projects/{p['id']}/bom", item_id=w["id"], qty=4)
    trainer.ok("POST", f"/api/projects/{p['id']}/bom", item_id=c["id"], qty=c["qty"] + 5)
    r = trainer.ok("GET", f"/api/projects/{p['id']}/ready")
    assert r["verdict"] == "Not ready" and r["checks"][0]["action"]["type"] == "request"
    d = trainer.ok("POST", f"/api/projects/{p['id']}/reserve")
    assert d["short"] == [{"item_id": c["id"], "label": "Castor wheel", "qty": 5}]
    assert find(trainer, "Robot wheel")["reserved"] >= 4
    trainer.ok("POST", "/api/stock/take", item_id=w["id"], qty=4, project_id=p["id"])
    b = next(x for x in trainer.ok("GET", f"/api/projects/{p['id']}")["bom"] if x["item_id"] == w["id"])
    assert b["issued"] == 4 and b["reserved"] == 0 and b["state"] == "issued"
    q = trainer.ok("POST", "/api/projects", name="Test rover 2", copy_from=str(p["id"]))
    assert len(q["bom"]) == 2 and q["bom"][0]["issued"] == 0


def test_task_permissions(intern, trainer, admin, srv):
    p = find(admin, "Campus weather station", "/api/projects")
    assert intern.post("/api/tasks", title="Sneaky", project_id=p["id"])[0] == 403
    assert trainer.patch(f"/api/projects/{p['id']}", name="Mine now")[0] == 403
    t = intern.ok("POST", "/api/tasks", title="My own task")
    assert intern.patch(f"/api/tasks/{t['id']}", assignee_id=1)[0] == 403
    assert intern.patch(f"/api/tasks/{t['id']}", status="blocked")[0] == 400
    assert srv.client("rohan").patch(f"/api/tasks/{t['id']}", status="done")[0] == 403
    intern.ok("PATCH", f"/api/tasks/{t['id']}", status="done")


def test_program_privacy_and_attendance(admin, trainer, intern):
    g = find(admin, "Open Build Mentorship", "/api/programs")
    p = admin.ok("POST", f"/api/programs/{g['id']}/people", name="Test Child", grp="Grade 6", contact="parent@example.com", status="enrolled", goal="robotics")
    see = lambda c: next(x for x in c.ok("GET", f"/api/programs/{g['id']}")["people"] if x["id"] == p["id"])
    assert see(admin)["contact"] == "parent@example.com" and see(trainer)["contact"] == "" and see(intern)["contact"] == see(intern)["goal"] == ""
    assert intern.get(f"/api/people/{p['id']}")[0] == 403 and intern.get(f"/api/notes/person/{p['id']}")[0] == 403
    m = trainer.ok("POST", f"/api/programs/{g['id']}/meets", title="Test session", start=slot(0, 9), repeat=3)
    assert m["count"] == 3
    d = trainer.ok("POST", f"/api/meets/{m['id']}/attendance", marks={str(p["id"]): 1})
    assert d["status"] == "done" and see(admin)["status"] == "active"
    assert intern.post(f"/api/meets/{m['id']}/attendance", marks={})[0] == 403
    assert trainer.post(f"/api/meets/{m['id']}/attendance", marks={"99999": 1})[0] == 400
    assert admin.ok("GET", f"/api/programs/{g['id']}/match?goal=arduino+robotics")[0]["name"] == "Meera Iyer"
    admin.ok("PATCH", f"/api/people/{p['id']}", remove=1)


def test_incubation_gates(admin, lead, trainer, intern):
    assert intern.get("/api/ventures")[0] == 403
    v = trainer.ok("POST", "/api/ventures", name="Test idea")
    assert trainer.post(f"/api/ventures/{v['id']}/stage", to="explore")[0] == 403
    s, d = admin.post(f"/api/ventures/{v['id']}/stage", to="explore")
    assert s == 409 and d["needs_reason"]
    admin.ok("PATCH", f"/api/ventures/{v['id']}", contact="Someone", problem="A real and clearly described problem", owner_id=2)
    admin.ok("POST", f"/api/ventures/{v['id']}/stage", to="explore")
    for k, r in zip(("problem", "team", "feasible", "lab", "impact"), (4, 4, 3, 5, 2)):
        d = trainer.ok("POST", f"/api/ventures/{v['id']}/rate", criterion=k, rating=r, evidence="seen")
    assert d["score"] == 25 * 4 / 5 + 20 * 4 / 5 + 20 * 3 / 5 + 20 + 15 * 2 / 5 == 74 and d["verdict"] == "advance"
    trainer.ok("PATCH", f"/api/ventures/{v['id']}", hold="Uses mains voltage")
    assert trainer.patch(f"/api/ventures/{v['id']}", hold="")[0] == 403
    assert lead.post(f"/api/ventures/{v['id']}/stage", to="prototype")[0] == 400
    admin.ok("PATCH", f"/api/ventures/{v['id']}", hold="")
    admin.ok("POST", f"/api/ventures/{v['id']}/stage", to="prototype")
    assert admin.post(f"/api/ventures/{v['id']}/stage", to="ready", reason="go")[0] == 403                # lead's call
    assert lead.post(f"/api/ventures/{v['id']}/stage", to="ready")[0] == 409
    lead.ok("POST", f"/api/ventures/{v['id']}/stage", to="ready", reason="Working prototype seen")


def test_changed_safety_page_must_be_read_again(admin, intern):
    a = next(x for x in intern.ok("GET", "/api/articles") if x["must_read"])
    intern.ok("POST", f"/api/articles/{a['id']}/read")
    get = lambda: next(x for x in intern.ok("GET", "/api/articles") if x["id"] == a["id"])
    assert get()["read_version"] == get()["version"]
    admin.ok("PATCH", f"/api/articles/{a['id']}", body="New rules")
    assert get()["read_version"] < get()["version"]
    assert intern.post("/api/articles", title="Fake SOP", kind="sop")[0] == 403
    assert intern.patch(f"/api/articles/{a['id']}", body="x")[0] == 403


# --------------------------------------------------------------------- ask
def ask(c, text): return c.ok("POST", "/api/ask", text=text)
def val(r, name): return next(f["value"] for f in r["fields"] if f["name"] == name)


ASKS = [
    ("Took 3 micro servos for robotic arm", "confirm", "Take 3 × Servo motor SG90"), ("take twenty five red leds", "confirm", "Take 25 × Red LED 5mm"), ("grab a couple of breadboards", "confirm", "Take 2 × Breadboard 400 pin"),
    ("borrow the vernier till friday", "confirm", "Borrow 1 × Digital caliper"), ("I need 5 castor wheels", "confirm", "Take 5 × Castor wheel"), ("used 2 220 ohm resistors", "confirm", "Take 2 × 220 ohm resistor"), ("took 3 servos", "choose", "Which one?"),
    ("where are the jumper wires?", "answer", "Jumper wires"), ("how many ultrasonic sensors do we have", "answer", "Ultrasonic"), ("where is the ardunio", "answer", "Arduino Uno"), ("arduino kitne hai", "answer", "Arduino Uno"), ("Where's the multimeter", "answer", "Digital multimeter"),
    ("return the multimeter", "confirm", "Return 1 × Digital multimeter"), ("add 20 castor wheels to stock", "confirm", "Add 20 × Castor wheel"), ("what's running low", "answer", "to reorder"), ("who has the caliper", "answer", "on loan"),
    ("book bench printer a tomorrow 5 to 6pm", "confirm", "Book Bench printer A"), ("book the 3d printer tomorrow", "choose", "Which machine?"), ("printer 2 nozzle is jammed", "confirm", "Report a fault on Bench printer B"), ("the laser cutter is smoking", "confirm", "Report a fault on Laser cutter 60W"),
    ("is the drill press free", "answer", "Drill press is"), ("what maintenance is due", "answer", "maintenance job"), ("is smart dustbin ready for friday", "answer", "Smart dustbin: not ready"), ("do we have parts for robotic arm", "answer", "ESP32 robotic arm"), ("what's stuck", "answer", "need a push"),
    ("add task sweep the floor for dev by monday", "confirm", "Add a task"), ("remind me to order filament on 5 jan", "confirm", "Add a task"), ("today's sessions", "answer", "session"), ("how do i solder", "answer", "to read"), ("can we run glow owl for 40", "answer", "Not yet"),
    ("take 2 glow owl kits", "confirm", "Take 2 × Glow owl kit"), ("new idea: noise meter for classrooms", "confirm", "Capture an idea"), ("weekly report", "answer", "Weekly report"), ("open machines", "go", "Opening machines"), ("cmp-0001", "go", "Arduino Uno"), ("banana helicopter", "help", "didn't get that"),
]


@pytest.mark.parametrize("text,kind,title", ASKS)
def test_ask(admin, text, kind, title):
    r = ask(admin, text)
    assert r["kind"] == kind and title.lower() in r["title"].lower(), (r["kind"], r["title"])


def test_ask_never_changes_anything(admin, srv):
    before = admin.ok("GET", "/api/pulse")["rev"]
    for t, _, _ in ASKS:
        ask(admin, t)
    assert admin.ok("GET", "/api/pulse")["rev"] == before


def test_ask_details(admin, trainer):
    r = ask(admin, "book bench printer a on 2031-03-04 from 2:30pm for 90 minutes")
    assert (val(r, "start"), val(r, "end")) == ("2031-03-04T14:30", "2031-03-04T16:00")
    r = ask(admin, "took 2 bo motors for robotic arm")
    assert val(r, "qty") == 2 and val(r, "project_id") == find(admin, "ESP32 robotic arm", "/api/projects")["id"]
    r = ask(admin, "the laser cutter is smoking")
    assert val(r, "severity") == "safety"
    r = ask(admin, "took 2 bo motors for robotic arm")
    a = r["action"]
    out = admin.ok(a["method"], a["url"], **a["body"], **{f["name"]: f["value"] for f in r["fields"]})
    assert out["item"]["name"] == "BO motor 100 RPM"
    assert "Not enough" in ask(admin, "do we have 5000 felt sheets")["text"]


@pytest.mark.parametrize("text", ["", " ", "?", "take", "book", "return", "add", "x" * 300, "🤖🔧", "'; DROP TABLE items;--", "<script>alert(1)</script>", "take 99999999999 servos", "take -5 wheels", "book laser 25:99 to 77", "%s %d {} {0}", "remind me", "is ready",
                                   "take 5", "where", "kitna", "add task", "book the laser on 31 feb", "((((", "\\", "return 0 multimeter"])
def test_ask_survives_anything(admin, text):
    assert admin.post("/api/ask", text=text)[0] == 200


# ---------------------------------------------------------------- security
def test_everything_needs_a_sign_in(srv):
    c = srv.client()
    for p in ("/api/items", "/api/today", "/api/users", "/api/backups", "/api/activity", "/api/export/inventory.csv", "/api/qr?t=x", "/api/file/1"):
        assert c.get(p)[0] == 401, p
    s, d = c.get("/api/state")
    assert s == 200 and set(d) == {"stage", "lab", "version"}
    assert c.post("/api/setup", lab_name="x", name="x", username="hacker", password="long enough pw")[0] == 409


def test_roles_are_enforced_by_the_server(intern, trainer, admin):
    for method, path, body in [("POST", "/api/items", {"name": "x"}), ("PATCH", "/api/items/1", {"name": "x"}), ("POST", "/api/stock/set", {"item_id": 1, "location_id": 1, "qty": 9}), ("POST", "/api/users", {"name": "x", "username": "xx", "role": "lead"}), ("PATCH", "/api/settings", {"lab_name": "x"}), ("GET", "/api/backups", None),
                               ("GET", "/api/activity", None), ("POST", "/api/machines", {"name": "x"}), ("POST", "/api/reqs", {"lines": []}), ("GET", "/api/export/inventory.csv", None), ("POST", "/api/restore", {}), ("POST", "/api/import/commit", {"items": []}), ("POST", "/api/items/merge", {}), ("POST", "/api/machines/1/induct", {"user_id": 5}), ("GET", "/api/report", None)]:
        assert intern.call(method, path, body)[0] == 403, path
    assert intern.post("/api/stock/add", item_id=1, qty=5, reason="restock")[0] == 403
    assert trainer.post("/api/users", name="x", username="xx")[0] == 403
    assert admin.post("/api/users", name="x", username="newlead", role="lead")[0] == 403
    assert admin.patch("/api/users/1", reset=1)[0] == 403 and admin.patch("/api/users/2", role="lead")[0] == 403


def test_uploads(admin, intern):
    png = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f030005fe02fea72e3b1c0000000049454e44ae426082")
    s, d = intern.upload("/api/files/machine/1", "bench.png", png)
    assert s == 200
    fid = d["ids"][0]
    s, b = intern.raw("GET", f"/api/file/{fid}")
    assert b == png and intern.head["content-type"] == "image/png"
    assert intern.upload("/api/files/machine/1", "evil.html", b"<script>1</script>")[0] == 415
    assert intern.upload("/api/files/machine/1", "evil.svg", b"<svg onload=alert(1)>")[0] == 415
    assert intern.upload("/api/files/machine/1", "x.exe", b"MZ")[0] == 415
    s, d = intern.upload("/api/files/machine/1", "../../../evil.txt", b"hello")
    assert s == 200
    f = next(x for x in intern.ok("GET", "/api/files/machine/1") if x["id"] == d["ids"][0])
    assert "/" not in f["name"]
    intern.raw("GET", f"/api/file/{f['id']}")
    assert "attachment" in intern.head["content-disposition"]
    assert intern.upload("/api/files/venture/1", "a.txt", b"x")[0] == 403
    assert intern.upload("/api/files/machine/1", "big.txt", b"x" * (11 * 2 ** 20))[0] == 413


def test_weird_requests_get_clean_errors(srv, admin):
    for body in (b"{", b"[]", b"null", b'"x"', b"\xff\xfe", b"[" * 5000):
        s, d = admin.raw("POST", "/api/ask", body)
        assert s in (200, 400), (body[:10], s)
    assert admin.get("/api/items/999999")[0] == 404 and admin.get("/api/items/99999999999999999999")[0] == 404 and admin.get("/api/nope")[0] == 404
    assert admin.call("DELETE", "/api/items")[0] == 405
    assert admin.post("/api/items", name={"a": 1})[0] == 400 and admin.post("/api/items", name="x" * 5000)[0] == 400
    assert admin.get("/api/report?from=junk")[0] == 400 and admin.get("/api/activity?before=junk")[0] == 400
    assert admin.post("/api/bookings", machine_id="1 OR 1=1", start="x", end="y")[0] == 400


def test_exports_defuse_formulas(admin):
    admin.ok("POST", "/api/items", name="=HYPERLINK(1)", kind="tool")
    s, d = admin.raw("GET", "/api/export/inventory.csv")
    assert s == 200 and b"'=HYPERLINK(1)" in d and d.startswith(b"\xef\xbb\xbf")
    assert admin.get("/api/export/users.csv")[0] == 404


def test_people_lifecycle_and_lockout(srv, lead):
    u = lead.ok("POST", "/api/users", name="New Person", username="newbie", role="intern")
    c = srv.client("newbie", pw=u["password"])
    s, d = c.get("/api/items")
    assert s == 403 and d["must_change"]
    assert c.post("/api/me/password", current=u["password"], password="short")[0] == 400
    assert c.post("/api/me/password", current=u["password"], password="newbie-newbie-1")[0] == 400
    c.ok("POST", "/api/me/password", current=u["password"], password="green tea at four")
    assert c.get("/api/items")[0] == 200
    bad = srv.client()
    got = [bad.post("/api/login", username="newbie", password="nope")[0] for _ in range(6)]
    assert got[:5] == [401] * 5 and got[5] == 429
    assert bad.post("/api/login", username="newbie", password="green tea at four")[0] == 429
    lead.ok("PATCH", f"/api/users/{u['id']}", active=0)
    assert c.get("/api/items")[0] == 401                                    # signed out at once
    me = lead.ok("GET", "/api/state")["me"]
    assert lead.patch(f"/api/users/{me['id']}", role="admin")[0] == 400           # the lab always has a lead


def test_logout_kills_the_session(srv):
    c = srv.client("rohan")
    old = c.cookie
    c.ok("POST", "/api/logout")
    c.cookie = old
    assert c.get("/api/items")[0] == 401


# ------------------------------------------------------------ data & upkeep
def test_every_screen_has_its_data(lead):
    for p in ("today", "items", "items?all=1", "loans", "locations", "locations/1", "kits", "stocktakes", "reqs", "reorder", "tidy", "machines", "machine-templates", "care", "tickets?all=1", "bookings", "projects?all=1", "tasks", "tasks?mine=1", "programs", "programs/1", "meets", "ventures", "articles", "checklists", "users", "notices", "calendar", "report", "backups", "activity", "search?q=servo", "notes/lab/0"):
        assert lead.get("/api/" + p)[0] == 200, p


# ------------------------------------------------- what is new on Cloudflare
def test_other_sites_cannot_act_for_you(admin):
    body = {"item_id": 1, "qty": 1}
    assert admin.call("POST", "/api/stock/take", body, headers={"X-FabOS": "0"})[0] == 403
    assert admin.call("POST", "/api/stock/take", body, headers={"Origin": "https://evil.example"})[0] == 403


def test_nobody_can_claim_an_email(srv):
    c = srv.client()
    s, d = c.call("GET", "/api/items", headers={"X-Visitor": "someone@example.com", "Cf-Access-Authenticated-User-Email": "someone@example.com"})
    assert s == 401 and d["error"] == "Please sign in."


def test_headers_and_cookie(srv):
    c = srv.client()
    s, _ = c.post("/api/login", username="rohan", password=PW)
    ck = c.head["set-cookie"].lower()
    assert s == 200 and ck.startswith("__host-fabos=") and "httponly" in ck and "secure" in ck and "samesite=strict" in ck
    assert c.head["cache-control"] == "no-store" and c.head["x-content-type-options"] == "nosniff"
    for p in ("/?desktop=1", "/m/"):
        assert c.raw("GET", p)[0] == 200
        csp = c.head["content-security-policy"]
        assert "script-src 'self'" in csp and "unsafe" not in csp and "http" not in csp and c.head["x-frame-options"] == "DENY"


def test_static_files_and_phones(srv):
    c = srv.client()
    for f in ("/", "/app.js", "/desk.css", "/desk.webmanifest", "/guide", "/m/", "/m/app.js", "/m/sw.js", "/m/pocket.webmanifest", "/shared/lib.js", "/shared/import.js", "/shared/fonts/jakarta.woff2"):
        assert c.raw("GET", f)[0] == 200, f
    for f in ("/src/lab.js", "/wrangler.jsonc", "/../package.json", "/%2e%2e/package.json", "/.dev.vars", "/package.json"):
        assert c.raw("GET", f)[0] == 404, f
    for ua, want in (("Mozilla/5.0 (Linux; Android 15) Mobile", 302), ("Mozilla/5.0 (iPhone)", 302), ("Mozilla/5.0 (Windows NT 10.0)", 200)):
        assert c.raw("GET", "/", headers={"User-Agent": ua})[0] == want
    assert c.raw("GET", "/?desktop=1", headers={"User-Agent": "Mozilla/5.0 (iPhone)"})[0] == 200


def test_import_is_all_or_nothing_and_safe_to_retry(admin):
    rows = [{"name": "Widget A", "kind": "component", "place": "Shelf Z", "qty": 12, "include": 1}, {"name": "Acetone", "kind": "consumable", "place": "Shelf Z", "qty": 2, "hazard": "Chemical", "include": 1}]
    before = len(admin.ok("GET", "/api/items"))
    assert admin.post("/api/import/commit", filename="x", items=[*rows, {"name": "", "include": 1}])[0] == 400
    assert len(admin.ok("GET", "/api/items")) == before
    for _ in range(2):
        s, d = admin.call("POST", "/api/import/commit", {"filename": "list.csv", "items": rows, "kits": [], "assets": []}, headers={"Idempotency-Key": "import-1"})
        assert s == 200 and d["items"] == 2
    assert len(admin.ok("GET", "/api/items")) == before + 2 and find(admin, "Acetone")["places"] == "Shelf Z"


def test_a_big_import_fits_the_free_plan(admin):
    rows = [{"name": f"Bulk part {i}", "kind": "component", "place": f"Rack {i % 40}", "bin": str(i), "qty": i, "include": 1} for i in range(2000)]
    t = time.time()
    assert admin.ok("POST", "/api/import/commit", filename="big.xlsx", items=rows)["items"] == 2000
    assert time.time() - t < 15
    admin.ok("GET", "/api/today")


def test_backup_and_restore(srv, lead, admin):
    r = lead.ok("POST", "/api/backups")
    s, b = lead.raw("GET", f"/api/backup/{r['name']}")
    d = json.loads(gzip.decompress(b))
    assert len(d["tables"]["items"]) > 20 and "sessions" not in d["tables"] and "blobs" not in d["tables"]
    q = find(admin, "Claw hammer")["qty"]
    admin.ok("POST", "/api/stock/take", item_id=find(admin, "Claw hammer")["id"], qty=2)
    assert admin.upload("/api/restore", "b.json.gz", b)[0] == 403                                  # lead only
    assert lead.upload("/api/restore", "b.json.gz", b"not a backup")[0] == 400
    broken = {**d, "tables": {**d["tables"], "stock": [{**d["tables"]["stock"][0], "item_id": 987654}]}}
    assert lead.upload("/api/restore", "b.json.gz", gzip.compress(json.dumps(broken).encode()))[0] != 200
    assert find(admin, "Claw hammer")["qty"] == q - 2                                               # a bad file changed nothing
    assert lead.upload("/api/restore", "b.json.gz", b)[0] == 200
    for c, u in ((lead, "asha"), (admin, "kabir")):
        assert c.get("/api/items")[0] == 401                                                        # everyone signs in again
        c.ok("POST", "/api/login", username=u, password=PW)
    assert find(admin, "Claw hammer")["qty"] == q
    assert admin.ok("GET", "/api/activity/verify")["ok"]
    assert any("before-restore" in x["name"] for x in admin.ok("GET", "/api/backups")["backups"])


def test_first_run_needs_the_setup_code_and_survives_a_restart():
    s = Server()
    try:
        c = s.client()
        assert c.ok("GET", "/api/state")["stage"] == "setup"
        me = dict(lab_name="Lab", name="Me", username="boss", password="kettle on the shelf")
        assert c.post("/api/setup", **me)[0] == 403 and c.post("/api/setup", **me, code="wrong")[0] == 403
        assert c.post("/api/setup", **{**me, "password": "password123"}, code=CODE)[0] == 400
        c.ok("POST", "/api/setup", **me, code=CODE, starter=1)
        assert c.ok("GET", "/api/state")["stage"] == "ready" and len(c.ok("GET", "/api/checklists")) == 3
        c.ok("POST", "/api/locations", name="Shelf")
        c.ok("POST", "/api/items", name="Keep me", qty=7, location_id=1)
        assert len([b for b in c.ok("GET", "/api/backups")["backups"] if "auto" in b["name"]]) == 1
        s.stop()
        s.start()
        assert c.ok("GET", "/api/items/1")["qty"] == 7
        x = s.client()
        got = [x.post("/api/recover", username="boss", code="nope")[0] for _ in range(5)]
        assert got == [403] * 3 + [429] * 2                                 # two wrong tries were used up above
        assert not s.errors()
    finally:
        s.stop()
        shutil.rmtree(s.dir, ignore_errors=True)


def test_locked_out_lead_gets_back_in_with_the_code():
    s = Server(seed=True)
    try:
        c = s.client()
        assert c.post("/api/recover", username="kabir", code=CODE)[0] == 400                        # leads only
        pw = c.ok("POST", "/api/recover", username="asha", code=CODE)["password"]
        c.ok("POST", "/api/login", username="asha", password=pw)
        assert c.get("/api/items")[1].get("must_change")
    finally:
        s.stop()
        shutil.rmtree(s.dir, ignore_errors=True)


def test_public_demo_is_locked_down():
    s = Server(DEMO="1", SOURCE_URL="https://github.com/x/y")
    try:
        c = s.client("asha")
        assert s.client().ok("GET", "/api/state")["source"] == "https://github.com/x/y"
        assert c.ok("GET", "/api/state")["demo"] is True
        i = find(c, "Robot wheel")
        c.ok("POST", "/api/stock/take", item_id=i["id"], qty=1)
        for m, p, b in (("POST", "/api/users", {"name": "x", "username": "xx"}), ("PATCH", "/api/users/1", {"active": 0}), ("POST", "/api/me/password", {}), ("PATCH", "/api/settings", {"lab_name": "x"}), ("POST", "/api/import/commit", {}), ("POST", "/api/restore", {}), ("POST", "/api/recover", {"username": "asha", "code": CODE})):
            assert c.call(m, p, b)[0] == 403, p
        assert c.upload("/api/files/item/1", "a.txt", b"x")[0] == 403
        x = s.client()
        assert [x.post("/api/login", username="asha", password="no")[0] for _ in range(8)] == [401] * 8      # nobody can lock the demo
        s.client("asha")
        assert not s.errors()
    finally:
        s.stop()
        shutil.rmtree(s.dir, ignore_errors=True)


def test_half_set_up_email_sign_in_lets_nobody_in():
    s = Server(ACCESS_TEAM="x.cloudflareaccess.com")
    try:
        assert s.client().get("/api/state")[0] == 500 and s.client().get("/api/items")[0] == 500
    finally:
        s.stop()
        shutil.rmtree(s.dir, ignore_errors=True)


def test_email_sign_in_refuses_missing_and_forged_passes():
    s = Server(seed=True, ACCESS_TEAM="x.cloudflareaccess.com", ACCESS_AUD="abc")
    try:
        c = s.client()
        enc = lambda o: base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip("=")
        claims = {"email": "asha@example.com", "aud": ["abc"], "iss": "https://x.cloudflareaccess.com", "exp": time.time() + 999}
        for t in ("", "a.b.c", f"{enc({'alg': 'none'})}.{enc(claims)}.", f"{enc({'alg': 'HS256', 'kid': '1'})}.{enc(claims)}.{enc('x')}"):
            assert c.call("GET", "/api/state", headers={"Cf-Access-Jwt-Assertion": t})[0] == 401
        assert c.post("/api/login", username="asha", password=PW)[0] == 401
    finally:
        s.stop()
        shutil.rmtree(s.dir, ignore_errors=True)


# ------------------------------------------------------------ running programs
def program(c, name="Test run", **kw):
    return c.ok("POST", "/api/programs", name=name, **kw)


def day(n): return (date.today() + timedelta(days=n)).isoformat()


def look(c, g): return next(x for x in c.ok("GET", "/api/portfolio")["list"] if x["id"] == g["id"])


def test_template_builds_a_dated_plan(srv, admin):
    g = program(admin, template="school", start=day(0))
    assert g["kind"] == "stem" and g["end"] == day(69)
    assert [p["title"] for p in g["phases"]][0] == "Agree dates with the school" and g["phases"][0]["start"] == day(0) and g["phases"][-1]["due"] == day(69)
    assert len(g["goals"]) == 4 and len(g["tasks"]) == 5 and all(t["program_id"] == g["id"] for t in g["tasks"]) and len(g["risks"]) == 2
    assert g["health"]["state"] == "good"
    assert admin.post("/api/programs", name="x", template="nope")[0] == 400


def test_next_cohort_moves_the_plan_not_the_people(srv, admin):
    g = program(admin, "Cohort one", template="workshop", start=day(-30))
    i = g["id"]
    admin.ok("POST", f"/api/programs/{i}/people", name="Someone", status="active")
    admin.ok("POST", f"/api/programs/{i}/spends", title="Glue", amount=100)
    admin.ok("POST", f"/api/programs/{i}/partners", name="A school", kind="school", status="active")
    n = program(admin, "Cohort two", copy_from=i, start=day(10))
    assert [p["title"] for p in n["phases"]] == [p["title"] for p in g["phases"]] and n["phases"][0]["start"] == day(10) and n["end"] == day(10 + 27)
    assert len(n["goals"]) == len(g["goals"]) and len(n["tasks"]) == 4 and not n["people"] and not n["spends"] and n["partners"][0]["status"] == "talking"


def test_goals_count_themselves(srv, admin):
    g = program(admin, start=day(-10), end=day(-0), kind="workshop")
    i = g["id"]
    for s, t in (("joined", 2), ("attendance", 80), ("sessions", 1), ("hours", 2)):
        admin.ok("POST", f"/api/programs/{i}/goals", source=s, target=t)
    admin.ok("POST", f"/api/programs/{i}/goals", source="manual", title="Repairs", target=10, actual=4, unit="repairs")
    a, b, w = (admin.ok("POST", f"/api/programs/{i}/people", name=n, status=s)["id"] for n, s in (("A", "active"), ("B", "active"), ("W", "enquiry")))
    m = admin.ok("POST", f"/api/programs/{i}/meets", title="One", start=slot(-1, 10), minutes=120)["id"]
    admin.ok("POST", f"/api/meets/{m}/attendance", marks={a: 1, b: 0})
    now = {o["title"]: (o["now"], o["state"]) for o in admin.ok("GET", f"/api/programs/{i}")["goals"]}
    assert now == {"People enrolled": (2, "met"), "Average attendance": (50, "behind"), "Sessions held": (1, "met"), "Learner hours": (2, "met"), "Repairs": (4, "behind")}
    assert admin.post(f"/api/programs/{i}/goals", source="attendance", target=120)[0] == 400 and admin.post(f"/api/programs/{i}/goals", source="joined", target=0)[0] == 400
    assert admin.post(f"/api/programs/{i}/goals", source="manual", target=3)[0] == 400


def test_health_says_why_and_recovers(srv, admin, lead):
    g = program(admin, start=day(-20), end=day(20))
    i = g["id"]
    h = lambda: look(admin, g)["health"]
    assert h()["state"] == "good"
    p = admin.ok("POST", f"/api/programs/{i}/phases", title="Setup", start=day(-20), due=day(-16))["id"]
    r = admin.ok("POST", f"/api/programs/{i}/risks", kind="issue", title="No room", level="high")["id"]
    d = admin.ok("POST", f"/api/programs/{i}/risks", kind="decision", title="Move it?", due=day(-1))["id"]
    x = h()
    assert x["state"] == "risk" and "16 days late" in x["why"][0]["text"] and x["why"][1]["text"] == "High issue: No room"
    admin.ok("PATCH", f"/api/phases/{p}", done=1)
    admin.ok("PATCH", f"/api/risks/{r}", close=1)
    assert admin.patch(f"/api/risks/{d}", close=1)[0] == 400                                   # a decision needs its reason
    admin.ok("PATCH", f"/api/risks/{d}", close=1, outcome="Yes, to Friday")
    assert h()["state"] == "good"
    # the person running it can raise the alarm, never hide one
    admin.ok("POST", f"/api/programs/{i}/updates", call="risk", done="It feels wrong")
    assert h()["state"] == "risk"
    admin.ok("POST", f"/api/programs/{i}/updates", call="good", done="Better")
    assert h()["state"] == "good"
    admin.ok("POST", f"/api/programs/{i}/risks", kind="issue", title="Fire", level="high")
    admin.ok("POST", f"/api/programs/{i}/risks", kind="issue", title="Flood", level="high")
    admin.ok("PATCH", f"/api/programs/{i}", budget=100)
    admin.ok("POST", f"/api/programs/{i}/spends", title="Pumps", amount=150)
    assert h()["state"] == "risk"
    admin.ok("PATCH", f"/api/programs/{i}", status="closed")
    assert h() == {"state": "closed", "score": None, "why": []}


def test_money_counts_approved_purchases_once(srv, lead, admin):
    g = program(admin, budget=1000, start=day(0))
    i = g["id"]
    pr = admin.ok("POST", "/api/projects", name="Under it", program_id=i)["id"]
    admin.ok("POST", f"/api/programs/{i}/spends", title="Tea", amount=50)
    for kw in ({"program_id": i}, {"project_id": pr}, {"program_id": i, "project_id": pr}):
        r = admin.ok("POST", "/api/reqs", title="Parts", lines=[{"label": "Bolt", "qty": 10, "cost": 5}], **kw)["id"]
        admin.ok("POST", f"/api/reqs/{r}/status", to="submitted")
        assert admin.ok("GET", f"/api/programs/{i}")["money"]["spent"] in (50, 100, 150)      # waiting ones don't count
        lead.ok("POST", f"/api/reqs/{r}/status", to="approved")
    x = admin.ok("GET", f"/api/programs/{i}")
    assert x["money"] == {"budget": 1000, "typed": 50, "bought": 150, "spent": 200, "left": 800, "part": 0.2} and len(x["buys"]) == 3


def test_who_may_run_a_program(srv, admin):
    trainer, intern = srv.client("meera"), srv.client("dev")
    me = find(admin, "Meera Iyer", "/api/users")["id"]
    theirs, other = program(admin, "Trainer's own", owner_id=me, budget=500), program(admin, "Not theirs", budget=500)
    t, o = theirs["id"], other["id"]
    line = dict(title="Phase", start=day(0), due=day(5))
    trainer.ok("POST", f"/api/programs/{t}/phases", **line)
    trainer.ok("POST", f"/api/programs/{t}/updates", call="good", done="Going well")
    for path, body in (("phases", line), ("goals", dict(source="joined", target=5)), ("spends", dict(title="x", amount=1)), ("partners", dict(name="x")), ("updates", dict(call="good", done="x"))):
        assert trainer.post(f"/api/programs/{o}/{path}", **body)[0] == 403, path
        assert intern.post(f"/api/programs/{t}/{path}", **body)[0] == 403, path
    assert trainer.patch(f"/api/programs/{t}", budget=9999)[0] == 403                          # budgets stay with admins
    d = trainer.ok("POST", f"/api/programs/{o}/risks", kind="decision", title="Bigger room?")["id"]
    assert trainer.patch(f"/api/risks/{d}", close=1, outcome="Yes")[0] == 403
    admin.ok("PATCH", f"/api/risks/{d}", close=1, outcome="Yes")
    assert intern.post(f"/api/programs/{t}/risks", kind="risk", title="x")[0] == 403


def test_interns_see_no_money_risks_or_contacts(srv, admin):
    intern = srv.client("dev")
    g = program(admin, budget=500, start=day(-5), end=day(5))
    i = g["id"]
    admin.ok("POST", f"/api/programs/{i}/risks", kind="issue", title="Secret worry", level="high")
    admin.ok("POST", f"/api/programs/{i}/partners", name="Shown", contact="hidden@example.com")
    admin.ok("POST", f"/api/programs/{i}/spends", title="Secret spend", amount=5000)
    for path in (f"/api/programs/{i}", "/api/portfolio", "/api/programs", "/api/today", "/api/calendar"):
        body = json.dumps(intern.ok("GET", path))
        assert "Secret" not in body and "hidden@" not in body and "budget is used" not in body and "Over budget" not in body, path
    assert intern.ok("GET", f"/api/programs/{i}")["budget"] is None and next(x for x in intern.ok("GET", "/api/programs") if x["id"] == i)["budget"] is None
    for path in ("/api/risks", "/api/partners", "/api/people", "/api/impact"):
        assert intern.get(path)[0] == 403, path


def test_program_tasks(srv, admin):
    trainer, intern = srv.client("rohan"), srv.client("dev")
    g = program(admin, "Task home")
    pr = admin.ok("POST", "/api/projects", name="Inside", program_id=g["id"])["id"]
    a = admin.ok("POST", "/api/tasks", title="Direct", program_id=g["id"])
    b = admin.ok("POST", "/api/tasks", title="Through a project", project_id=pr, program_id=1)
    assert a["program"] == b["program"] == "Task home" and b["program_id"] is None
    assert {t["title"] for t in admin.ok("GET", f"/api/programs/{g['id']}")["tasks"]} == {"Direct", "Through a project"}
    assert intern.patch(f"/api/tasks/{a['id']}", title="Mine now")[0] == 403 and trainer.patch(f"/api/tasks/{a['id']}", title="Mine now")[0] == 403


def test_impact_report_adds_up(srv, admin):
    g = program(admin, "Only this", start=day(-20))
    i = g["id"]
    ids = [admin.ok("POST", f"/api/programs/{i}/people", name=n, status="active", grp="Grade 6")["id"] for n in "XYZ"]
    for back, marks in ((-10, (1, 1, 0)), (-3, (1, 0, 0))):
        m = admin.ok("POST", f"/api/programs/{i}/meets", title="S", start=slot(back, 10), minutes=90)["id"]
        admin.ok("POST", f"/api/meets/{m}/attendance", marks=dict(zip(ids, marks)))
    admin.ok("POST", f"/api/programs/{i}/updates", call="good", done="x", win="It flew")
    r = admin.ok("GET", f"/api/impact?program={i}&from={day(-30)}&to={day(0)}")
    t = r["totals"]
    assert (t["reached"], t["sessions"], t["attendance"]) == (2, 2, 50) and t["hours"] in (4, 5) and r["groups"] == [{"name": "Grade 6", "n": 3}] and r["wins"][0]["win"] == "It flew"
    assert admin.ok("GET", f"/api/impact?program={i}&from={day(-5)}&to={day(0)}")["totals"]["reached"] == 1
    assert admin.get(f"/api/impact?from={day(1)}&to={day(0)}")[0] == 400 and admin.get("/api/impact?from=x")[0] == 400
    assert admin.get("/api/impact?program=1%20OR%201=1")[0] == 200


@pytest.mark.parametrize("text,title,link", [
    ("How are the programs doing?", "programs running", "/programs"), ("which goals are behind?", "goal", "/programs"), ("decisions waiting", "decision", "/programs/risks"), ("how is school maker days going", "School Maker Days", "/programs/2"),
    ("how is robotic arm", "ESP32 robotic arm", "/projects/1"), ("budget for first build pilot", "left", "/programs/3/impact"), ("how many learners do we have", "active learner", "/people"), ("impact report", "Impact report", "/impact")])
def test_ask_about_programs(srv, lead, text, title, link):
    r = lead.ok("POST", "/api/ask", text=text)
    assert title in r["title"] and r["link"] == link


def test_ask_logs_a_risk(srv, lead):
    intern = srv.client("dev")
    r = lead.ok("POST", "/api/ask", text="add risk exams clash with sessions for school maker days")
    assert r["action"]["url"] == "/api/programs/2/risks" and r["fields"][0]["value"] == "Exams clash with sessions"
    assert intern.ok("POST", "/api/ask", text="budget left")["kind"] == "help" and not intern.ok("POST", "/api/ask", text="open risks").get("rows")


def test_program_dates_and_exports(srv, admin):
    assert admin.post("/api/programs", name="Backwards", start=day(5), end=day(1))[0] == 400
    g = program(admin, start=day(0), end=day(9))
    assert admin.patch(f"/api/programs/{g['id']}", end=day(-1))[0] == 400
    admin.ok("POST", f"/api/programs/{g['id']}/people", name="Contacted", contact="private@example.com")
    for kind in ("programs", "learners", "sessions", "risks"):
        status, body = admin.get(f"/api/export/{kind}.csv")
        assert status == 200 and "private@" not in str(body), kind


# ----------------------------------------------------------- putting mistakes right
def test_delete_a_program_made_by_mistake(srv, admin, lead):
    g = program(admin, "Oops", template="workshop", start=day(0))
    i = g["id"]
    pr = admin.ok("POST", "/api/projects", name="Stays", program_id=i)["id"]
    p = admin.ok("POST", f"/api/programs/{i}/people", name="P", status="active")["id"]
    admin.ok("POST", f"/api/notes/person/{p}", body="private words")
    m = admin.ok("POST", f"/api/programs/{i}/meets", title="S", start=slot(0, 9))["id"]
    assert srv.client("meera").call("DELETE", f"/api/programs/{i}")[0] == 403
    admin.ok("POST", f"/api/meets/{m}/attendance", marks={p: 1})
    s, d = admin.call("DELETE", f"/api/programs/{i}")
    assert s == 409 and "only the lead" in d["error"]                                        # real history needs the lead
    lead.ok("DELETE", f"/api/programs/{i}")
    assert admin.get(f"/api/programs/{i}")[0] == 404 and admin.ok("GET", f"/api/projects/{pr}")["program_id"] is None


def test_delete_a_wrong_series(srv, admin):
    i = program(admin, "Series")["id"]
    m = admin.ok("POST", f"/api/programs/{i}/meets", title="Weekly", start=slot(1, 9), repeat=6)["id"]
    second = sorted(admin.ok("GET", f"/api/programs/{i}")["meets"], key=lambda x: x["start"])[1]["id"]
    assert admin.ok("DELETE", f"/api/meets/{second}?later=1")["count"] == 5
    assert [x["id"] for x in admin.ok("GET", f"/api/programs/{i}")["meets"]] == [m]


def test_correct_updates_notes_and_people(srv, admin):
    a, b = program(admin, "Wrong place")["id"], program(admin, "Right place", seats=1)["id"]
    u = admin.ok("POST", f"/api/programs/{a}/updates", call="good", done="Tpyo")["id"]
    admin.ok("PATCH", f"/api/updates/{u}", done="Typo")
    assert srv.client("meera").patch(f"/api/updates/{u}", done="x")[0] == 403
    assert admin.ok("GET", f"/api/programs/{a}")["updates"][0]["done"] == "Typo"
    admin.ok("PATCH", f"/api/updates/{u}", remove=1)
    assert not admin.ok("GET", f"/api/programs/{a}")["updates"]
    n = admin.ok("POST", f"/api/notes/program/{a}", body="helo")["id"]
    admin.ok("PATCH", f"/api/notes/{n}", body="hello")
    assert srv.client("asha").patch(f"/api/notes/{n}", body="not yours")[0] == 403 and admin.ok("GET", f"/api/notes/program/{a}")[0]["body"] == "hello"
    p, q = (admin.ok("POST", f"/api/programs/{a}/people", name=x, status="active")["id"] for x in "PQ")
    admin.ok("PATCH", f"/api/people/{p}", program_id=b)
    assert admin.patch(f"/api/people/{q}", program_id=b)[0] == 409                              # full
    assert [x["id"] for x in admin.ok("GET", f"/api/programs/{b}")["people"]] == [p]


def test_move_a_task(srv, admin):
    i = program(admin, "Task moves")["id"]
    pr = admin.ok("POST", "/api/projects", name="Task target")["id"]
    t = admin.ok("POST", "/api/tasks", title="Lost", program_id=i)["id"]
    x = admin.ok("PATCH", f"/api/tasks/{t}", project_id=pr)
    assert x["project_id"] == pr and x["program_id"] is None
    x = admin.ok("PATCH", f"/api/tasks/{t}", project_id=None, program_id=i)
    assert x["project_id"] is None and x["program_id"] == i


def test_delete_only_what_nothing_depends_on(srv, admin):
    it = admin.ok("POST", "/api/items", name="Mistyped thing", kind="component", qty=5, location_id=1)["id"]
    used = admin.ok("POST", "/api/items", name="Used thing", kind="component", qty=5, location_id=1)["id"]
    admin.ok("POST", "/api/stock/take", item_id=used, qty=1)
    pr = admin.ok("POST", "/api/projects", name="Used project")["id"]
    admin.ok("POST", "/api/stock/take", item_id=used, qty=1, project_id=pr)
    admin.ok("DELETE", f"/api/items/{it}")
    assert admin.get(f"/api/items/{it}")[0] == 404 and admin.call("DELETE", f"/api/items/{used}")[0] == 409 and admin.call("DELETE", f"/api/projects/{pr}")[0] == 409
    assert srv.client("meera").call("DELETE", f"/api/items/{used}")[0] == 403
    empty = admin.ok("POST", "/api/projects", name="Empty")["id"]
    admin.ok("DELETE", f"/api/projects/{empty}")
    v = admin.ok("POST", "/api/ventures", name="Not an idea")["id"]
    admin.ok("DELETE", f"/api/ventures/{v}")
    r = admin.ok("POST", "/api/reqs", title="Wrong", lines=[{"label": "x", "qty": 1}])["id"]
    admin.ok("DELETE", f"/api/reqs/{r}")
    m = admin.ok("POST", "/api/machines", name="Ghost", type="x")["id"]
    admin.ok("DELETE", f"/api/machines/{m}")


def test_correct_machine_records(srv, admin):
    m = admin.ok("POST", "/api/machines", name="Fixable", type="x", bookable=1)["id"]
    p = admin.ok("POST", f"/api/machines/{m}/plans", title="Oil it", every_days=30)
    plan = next(x for x in admin.ok("GET", f"/api/machines/{m}")["plans"] if x["title"] == "Oil it")
    admin.ok("POST", f"/api/machines/{m}/service", plan_id=plan["id"], note="By mistake")
    s = admin.ok("GET", f"/api/machines/{m}")["services"][0]["id"]
    admin.ok("PATCH", f"/api/services/{s}", note="Oiled", cost=20)
    admin.ok("PATCH", f"/api/services/{s}", remove=1)
    x = admin.ok("GET", f"/api/machines/{m}")
    assert not x["services"] and x["plans"][0]["last_done"] is None
    b = admin.ok("POST", "/api/bookings", machine_id=m, start=slot(1, 9), end=slot(1, 10))["id"]
    admin.ok("PATCH", f"/api/bookings/{b}", start=slot(1, 11), end=slot(1, 12), purpose="Later")
    admin.ok("PATCH", f"/api/bookings/{b}", finish=1, used_hours=10)
    admin.ok("PATCH", f"/api/bookings/{b}", used_hours=1)
    assert admin.ok("GET", f"/api/machines/{m}")["hours"] == 1
    t = admin.ok("POST", "/api/tickets", machine_id=m, title="Smoek", severity="stops-work")["id"]
    admin.ok("PATCH", f"/api/tickets/{t}", title="Smoke")
    admin.ok("DELETE", f"/api/tickets/{t}")
    assert admin.ok("GET", f"/api/machines/{m}")["status"] == "down"                              # never silently back in service


def test_undo_an_import(srv, admin):
    before = len(admin.ok("GET", "/api/items"))
    r = admin.ok("POST", "/api/import/commit", filename="wrong.xlsx", items=[{"name": f"Imported {k}", "qty": 5, "place": "Import shelf"} for k in range(4)], kits=[{"name": "Imported kit", "lines": [{"label": "x", "row": 0, "qty": 1}]}], assets=[{"name": "PC 1"}])
    assert (r["items"], r["kits"], r["assets"]) == (4, 1, 1)
    admin.ok("POST", "/api/stock/take", item_id=find(admin, "Imported 3")["id"], qty=1)
    assert admin.ok("GET", "/api/import/last")["items"] == 4
    u = admin.ok("POST", "/api/import/undo")
    assert u == {"items": 3, "kits": 1, "machines": 1, "kept": 1} and len(admin.ok("GET", "/api/items")) == before + 1
    assert admin.post("/api/import/undo")[0] == 400


def test_rename_a_username(srv, lead):
    u = lead.ok("POST", "/api/users", name="Typo", username="tpyo", role="intern")["id"]
    lead.ok("PATCH", f"/api/users/{u}", username="typo")
    assert lead.patch(f"/api/users/{u}", username="asha")[0] == 400
