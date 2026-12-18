"""Reports what each call to a paid service used to AtomicUnit, over HTTP. Python 3.9 or later, no packages needed.

Copy this file into the app as atomicunit.py. Set POLICY to the owner's choice, and ATOMICUNIT_INGESTION_KEY in the
server's environment. For anonymous ids also set ATOMICUNIT_ID_SECRET, which never leaves the app.

    from atomicunit import track
    answer = client.chat.completions.create(model="gpt-6-luna", messages=messages)
    track("openai", answer.model, answer.usage, customer=firm.id, feature="insights")

track() only puts the record in a queue. It never raises and never waits for the network.
"""
import atexit, base64, collections, decimal, hashlib, hmac, json, logging, os, re, sys, threading, time, urllib.error, urllib.request, uuid
from datetime import datetime, timezone

# The owner's reporting choice, as AtomicUnit's Setup page gives it: "named", "anonymous" or "disabled".
POLICY = {"customer": "anonymous", "user": "anonymous", "feature": "named", "agent": "named", "activity": "named"}

_log = logging.getLogger("atomicunit")
_queue = collections.deque()
_lock = threading.RLock()
_sending = threading.Lock()
_wake = threading.Event()
_worker = None
_warned = {}
_MOST = 2000  # waiting records; beyond that the newest are dropped, not the app's work
_PLAIN = {"model", "quantities", "cost_usd", "service_tier", "platform", "run", "id", "at"}


def track(service, model=None, usage=None, **more):
    """Records one call. `usage` is the provider's own usage object. Pass customer=None where there is no customer.

    more: customer, user, feature, agent, activity and run (ids); customer_name, user_name, feature_name, agent_name;
    service_tier; quantities={"credits": 2} or cost_usd="0.01" for services without a usage object; id, to count a
    repeat once.
    """
    try:
        if os.environ.get("ATOMICUNIT_DISABLED", "") not in ("", "0", "false"):
            return
        call = {"id": str(uuid.uuid4()), "at": datetime.now(timezone.utc).isoformat(), "service": service}
        if model is not None:
            call["model"] = model
        if usage is not None or not ("quantities" in more or "cost_usd" in more):
            call["usage"] = _counts(usage)
        secret = os.environ.get("ATOMICUNIT_ID_SECRET")
        for field, value in more.items():
            if field in _PLAIN:
                if value is not None:
                    call[field] = value
                continue
            kind = field[:-5] if field.endswith("_name") else field
            mode = POLICY.get(kind)
            if mode not in ("named", "anonymous") or (field != kind and mode != "named"):
                continue  # not allowed, or not known
            if field == kind and value is not None and (mode == "anonymous" or (secret and kind in ("customer", "user"))):
                if not secret:
                    _warn("secret", "ATOMICUNIT_ID_SECRET isn't set, so anonymous ids are left out")
                    continue
                value = code(kind, value, secret)
            call[field] = value
        text = json.dumps(call, allow_nan=False, default=_plain)
        with _lock:
            if len(_queue) >= _MOST:
                return _warn("full", "Too many records are waiting; new ones are dropped")
            _queue.append(text)
            _start()
        _wake.set()
    except Exception as error:  # reporting a cost must never break the app
        _warn("track", "A record was left out: %s" % type(error).__name__)


def code(kind, value, secret):
    """The same code AtomicUnit's SDK for Node.js makes from this id and secret."""
    made = hmac.new(secret.encode(), ("atomicunit:v1:%s:0::%s" % (kind, value)).encode(), hashlib.sha256).digest()
    return "p_" + base64.urlsafe_b64encode(made).decode()[:22]


def flush(timeout=5.0):
    """Sends what is waiting. Call it before a script, or a serverless function that stops after its answer, ends."""
    until = time.monotonic() + timeout
    while _queue and time.monotonic() < until:
        if not _send(max(0.1, until - time.monotonic())):
            return


def _plain(value):
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, (decimal.Decimal, uuid.UUID)):
        return str(value)
    raise TypeError("not an id or a number")


def _counts(usage):
    """Only the numbers and short words of the usage object, so nothing else can leave by accident."""
    for method in ("model_dump", "dict", "to_dict"):
        if not isinstance(usage, dict) and callable(getattr(usage, method, None)):
            usage = getattr(usage, method)()
            break

    def keep(value, depth):
        if isinstance(value, dict) and depth < 5:
            return {str(k): kept for k, v in value.items() if (kept := keep(v, depth + 1)) is not None}
        if isinstance(value, (list, tuple)) and depth < 5:
            return [kept for v in value[:50] if (kept := keep(v, depth + 1)) is not None]
        value = getattr(value, "value", value)  # an enum
        if isinstance(value, (bool, int)) or (isinstance(value, float) and abs(value) < 1e15):
            return value
        return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:/-]{1,64}", value) else None

    return keep(usage, 0)


def _start():
    global _worker
    # A server that forks its workers leaves the thread behind, so this is checked each time.
    if _worker is None or not _worker.is_alive():
        _worker = threading.Thread(target=_run, name="atomicunit", daemon=True)
        _worker.start()


def _run():
    wait = 1.0
    while True:
        _wake.wait()
        time.sleep(wait)  # so that calls close together go out together
        _wake.clear()
        wait = 1.0
        while _queue:
            if not _send(5.0):
                wait = 30.0
                _wake.set()
                break


def _send(timeout):
    """One request. False: try the same records again later."""
    if not _sending.acquire(timeout=timeout):
        return False
    try:
        with _lock:
            batch, size = [], 0
            for text in _queue:
                size += len(text) + 1
                if batch and (len(batch) == 100 or size > 200000):
                    break
                batch.append(text)
        if not batch:
            return True
        sent = _post(batch, timeout)
        if sent:
            with _lock:
                for _ in batch:
                    _queue.popleft()
        return sent
    finally:
        _sending.release()


def _post(batch, timeout):
    body = '{"calls":[%s]}' % ",".join(batch)
    url = os.environ.get("ATOMICUNIT_ENDPOINT", "https://www.atomicunit.io").rstrip("/") + "/api/v1/calls"
    if os.environ.get("ATOMICUNIT_DRY_RUN", "") not in ("", "0", "false"):
        print("[atomicunit] Dry run, nothing is sent. POST %s\n%s" % (url, json.dumps(json.loads(body), indent=2)), file=sys.stderr)
        return True
    key = os.environ.get("ATOMICUNIT_INGESTION_KEY")
    if not key:
        _warn("key", "ATOMICUNIT_INGESTION_KEY isn't set, so no costs are recorded")
        return True
    try:
        request = urllib.request.Request(url, body.encode(), {"authorization": "Bearer " + key, "content-type": "application/json", "user-agent": "atomicunit-http-python"})
        with _opener.open(request, timeout=timeout) as answer:
            results = json.loads(answer.read(1000000)).get("results", [])
        for r in results:
            if r.get("status") == "rejected":
                _warn(r.get("code"), "AtomicUnit refused a record: %s" % r.get("message"))
            for note in r.get("notes", []):
                _warn(note, "AtomicUnit left something out: %s" % note)
        return True
    except urllib.error.HTTPError as error:
        if error.code == 429 or error.code >= 500:
            _warn(error.code, "AtomicUnit answered %d; trying again later" % error.code)
            return False
        _warn(error.code, "AtomicUnit refused the records (HTTP %d); they are dropped" % error.code)
        return True
    except Exception as error:
        _warn("network", "AtomicUnit can't be reached (%s); trying again later" % type(error).__name__)
        return False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # the key travels with every request


_opener = urllib.request.build_opener(_NoRedirect)


def _warn(kind, message):
    now = time.monotonic()
    if now - _warned.get(kind, -600) >= 600:  # the same problem at most once in ten minutes
        _warned[kind] = now
        _log.warning(message)


def _after_fork():
    global _lock, _sending, _wake, _worker
    _lock, _sending, _wake, _worker = threading.RLock(), threading.Lock(), threading.Event(), None
    _queue.clear()  # the parent still has these


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)
atexit.register(flush)
