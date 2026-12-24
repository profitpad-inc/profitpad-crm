#!/usr/bin/env python3
"""Fills a ProfitPad CRM tenant with sample records for every native object,
plus associations between them, using only the public API.

Also adds and publishes the landing pages in scripts/landing-pages/ (see
LANDING_PAGES) and the custom views in scripts/sample-views/ (see VIEWS),
which needs the "schema" scope.

Text messages are saved as past conversations and never sent. That needs an
admin key; with another key they are skipped.

Run it, paste an API key (scopes "read", "write" and "schema", or "admin"), done:
  /usr/bin/python3 scripts/generate_sample_data.py
Or give the key in PCRM_API_KEY to skip the question (the sandbox reset,
deploy/sandbox/reset.sh, does that).

To add only the NPS surveys and the custom views to a CRM that already has
contacts (nothing else is created; do not run it twice, it adds more each time):
  /usr/bin/python3 scripts/generate_sample_data.py nps

The API must be running (cd api && npm run dev). Set PCRM_API_URL to point
somewhere other than http://127.0.0.1:3000. Every run adds a fresh set of
records; unique values (emails, domains, SKUs, numbers) carry a per-run tag so
runs never collide.

Notification emails (Settings > Notification emails) are turned off while it
runs, so creating sample users and assigning them tasks sends nobody an
invite or task email, and turned back on at the end, even if it stops early.
That needs an admin key, or a key whose user has the Integrations permission.
"""

import getpass
import json
import os
import random
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

BASE_URL = os.environ.get("PCRM_API_URL", "http://127.0.0.1:3000").rstrip("/")
RUN = "%04x" % random.randrange(16 ** 4)
NOW = datetime.now(timezone.utc)

FIRST = ["Ada", "Grace", "Alan", "Katherine", "Linus", "Margaret", "Tim", "Barbara", "Dennis", "Radia",
         "Ken", "Frances", "Edsger", "Hedy", "John", "Shafi", "Donald", "Lynn", "Vint", "Joan"]
LAST = ["Lovelace", "Hopper", "Turing", "Johnson", "Torvalds", "Hamilton", "Berners-Lee", "Liskov", "Ritchie",
        "Perlman", "Thompson", "Allen", "Dijkstra", "Lamarr", "McCarthy", "Goldwasser", "Knuth", "Conway", "Cerf", "Clarke"]
COMPANY_WORDS = ["Northwind", "Contoso", "Globex", "Initech", "Umbrella", "Stark", "Wayne", "Acme", "Hooli", "Vandelay",
                 "Soylent", "Tyrell", "Cyberdyne", "Wonka", "Gringotts", "Monarch", "Pied Piper", "Aperture", "Massive", "Oscorp"]
COMPANY_SUFFIX = ["Labs", "Industries", "Systems", "Group", "Partners", "Supply", "Logistics", "Foods", "Health", "Media"]
INDUSTRIES = ["Software", "Manufacturing", "Retail", "Healthcare", "Logistics", "Finance", "Education", "Construction"]
CITIES = [("Toronto", "ON", "CA"), ("Vancouver", "BC", "CA"), ("Austin", "TX", "US"), ("Denver", "CO", "US"),
          ("Chicago", "IL", "US"), ("Seattle", "WA", "US"), ("Boston", "MA", "US"), ("Calgary", "AB", "CA")]
TITLES = ["CEO", "CFO", "Operations Manager", "Purchasing Lead", "Sales Director", "Office Manager", "Engineer", "Buyer"]
PRODUCTS = ["Widget", "Gadget", "Sprocket", "Gear", "Valve", "Bracket", "Sensor", "Panel", "Cable", "Fitting",
            "Pump", "Filter", "Hinge", "Bearing", "Switch"]
WORDS = ["follow up", "pricing", "renewal", "onboarding", "demo", "contract", "shipping", "invoice", "kickoff", "review"]

COUNTS = {
    "users": 8, "teams": 3, "companies": 25, "contacts": 100, "deals": 40, "tickets": 25, "services": 10,
    "products": 15, "quotes": 15, "invoices": 20, "payments": 20, "carts": 10, "orders": 15,
    "calls": 60, "emails": 80, "notes": 50, "tasks": 50, "files": 10, "forms": 4,
    "form_submissions": 30, "marketing_events": 6, "marketing_event_participations": 50, "object_events": 5,
    "object_event_occurrences": 40, "text_conversations": 25,
}

# Text message conversations: (who, what), "us" being the contact's owner.
# {first} is the contact's first name, {me} the owner's.
CONVERSATIONS = [
    [("us", "Hi {first}, it's {me}. Are we still on for our call tomorrow at 10?"),
     ("them", "Yes, 10 works. Talk then!"),
     ("us", "Great, I'll call this number.")],
    [("us", "Hi {first}, I just emailed the updated quote. Let me know if anything looks off."),
     ("them", "Got it, thanks. Can you add 5 more units?"),
     ("us", "Sure, the new version is in your inbox."),
     ("them", "Perfect 👍")],
    [("them", "Hi {me}, any update on our order?"),
     ("us", "Hi {first}! It ships this afternoon and should arrive Thursday."),
     ("them", "Thank you!"),
     ("us", "🚚")],
    [("them", "Running about 10 minutes late, sorry"),
     ("us", "No problem {first}, see you soon.")],
    [("us", "Hi {first}, thanks for meeting with us today. I'll send the summary by end of day."),
     ("them", "Sounds good. Could you include the pricing for the annual plan too?"),
     ("us", "Will do.")],
    [("us", "Hi {first}, your technician will be there between 1 and 3 pm today."),
     ("them", "Ok. Please use the side entrance, the front door is being repaired."),
     ("us", "Thanks for letting us know, I'll pass that on."),
     ("them", "All done, they were great"),
     ("us", "Happy to hear it! Call me if anything comes up.")],
    [("them", "Is this still the best number for {me}?"),
     ("us", "Yes, it's me. What can I do for you, {first}?"),
     ("them", "We'd like to move the kickoff to next week. Is Tuesday free?"),
     ("us", "Tuesday at 2 pm is open. I'll send an invite."),
     ("them", "Booked, thanks")],
    [("us", "Hi {first}, it's {me}. I tried calling earlier about your renewal. When is a good time to talk?")],
]
# What was said on the sample phone calls that took place, by direction. {first}
# is the contact, {me} their owner. Written on the call's Transcript as
# api/src/calling/transcripts.ts writes a real one.
CALL_SCRIPTS = {
    "outbound": [
        [("them", "Hello, {first} speaking."),
         ("us", "Hi {first}, it's {me}. I'm calling about the quote I sent last week. Did you get a chance to look at it?"),
         ("them", "I did, yes. The pricing looks fine overall. My only question is the delivery time. It says four weeks."),
         ("us", "That's the standard time. If you confirm by Friday, I can get you into the next batch, and that ships in about two weeks."),
         ("them", "Two weeks would work much better for us. Let me check with our finance team and get back to you tomorrow."),
         ("us", "Perfect. I'll send you a short summary by email so you have the dates in writing."),
         ("them", "Great, thank you. Talk tomorrow.")],
        [("them", "Hello?"),
         ("us", "Hi {first}, this is {me}. Your plan renews next month, so I wanted to check in before then. How is everything going?"),
         ("them", "Pretty well. The team uses it every day now. We did have a small problem with one of the sensors in the fall, but support sorted it out."),
         ("us", "Glad to hear that. Would you like to keep the same plan, or has anything changed on your side?"),
         ("them", "We're opening a second location in the spring, so we'll probably need more units. Could you price that out?"),
         ("us", "Of course. How many people will be there?"),
         ("them", "Around fifteen to start."),
         ("us", "Okay, I'll put together two options and send them over by Thursday."),
         ("them", "Sounds good. Thanks for calling.")],
        [("them", "Hi, this is {first}."),
         ("us", "Hi {first}, it's {me}. I want to go over the plan for the kickoff. Is now still a good time?"),
         ("them", "Yes, go ahead."),
         ("us", "We'd start on Monday with the setup, and then train your team on Wednesday. The training takes about two hours."),
         ("them", "Wednesday morning is hard for us. Could we do the afternoon?"),
         ("us", "Sure, two o'clock works. I'll move it and send a new invite."),
         ("them", "Great. And who should we call if something comes up over the weekend?"),
         ("us", "You can reach our support line any time, and I'll be checking my messages too.")],
    ],
    "inbound": [
        [("us", "Hi, this is {me}. How can I help?"),
         ("them", "Hi {me}, it's {first}. I'm calling about our last order. Two of the boxes haven't arrived yet."),
         ("us", "I'm sorry about that. Let me take a look. I see three boxes on that order, and one was delivered on Tuesday."),
         ("them", "Right, that's the one we have."),
         ("us", "The other two left the warehouse yesterday, so they should be with you by the end of the week. I'll send you the tracking number."),
         ("them", "That would help, thanks. We have a job on Monday and we need the brackets for it."),
         ("us", "Understood. If they aren't there by Friday at noon, call me and I'll have a replacement sent overnight."),
         ("them", "Perfect. I appreciate it.")],
        [("us", "Good morning, {me} speaking."),
         ("them", "Morning, it's {first}. I have a question about the invoice we got. There's a charge on it I don't recognize."),
         ("us", "Sure, let's look at it together. Which line is it?"),
         ("them", "The third one. It says installation, but we did that ourselves."),
         ("us", "You're right, that shouldn't be there. I'll have it taken off and send you a corrected invoice today."),
         ("them", "Thank you. Should I wait to pay until the new one comes?"),
         ("us", "Yes please, just ignore the first one.")],
        [("us", "Hello, this is {me}."),
         ("them", "Hi, it's {first}. I saw your demo last week, and I'd like to show it to my manager. Could we set up another one?"),
         ("us", "Happy to. Is there anything your manager will want to see in particular?"),
         ("them", "Mostly the reporting, and how long it takes to get started."),
         ("us", "Okay, I'll keep it to half an hour and focus on those two. How does Thursday at eleven sound?"),
         ("them", "Thursday is good. Please send the invite to both of us."),
         ("us", "Will do. See you both on Thursday.")],
    ],
}
TEXT_FAILED = "The phone is off or out of reach."  # as api/src/sms/twilio.ts words it

# Landing pages made from HTML files in scripts/landing-pages/, created and
# published. Slugs are unique, so a page whose slug already exists is skipped.
LANDING_PAGES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "landing-pages")
LANDING_PAGES = [
    {"file": "profitpad-crm.html", "name": "ProfitPad CRM", "slug": "profitpad-crm",
     "description": "Landing page about ProfitPad CRM: free and open source, what it costs, how ProfitPad makes money, "
                    "why it is free, and custom views. Styled after profitpad.com.",
     "meta_title": "ProfitPad CRM | The free, open-source CRM you shape with AI",
     "meta_description": "ProfitPad CRM is free and open source. No licence or per-seat fees, just your server. "
                         "Ask AI for the exact views your team needs. We only make money if you hire us to set it up."},
]

# Custom views in scripts/sample-views/ (<file>.tsx and <file>.queries.json),
# created and published, and linked in the default sidebar right below the view
# named in "below". A view whose slug already exists is skipped.
VIEWS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample-views")
VIEWS = [
    {"file": "nps-surveys", "name": "NPS surveys", "slug": "nps-surveys", "icon": "gauge", "audience": "everyone",
     "below": "reporting",
     "description": "The NPS score with its change, trend, places and survey sends, and the contacts surveyed with their "
                    "scores and comments, for every NPS survey form."},
]

# NPS surveys: (form name, page address, share of the contacts it is sent to)
NPS_FORMS = [("Branch customer NPS", "nps-branch", 0.6), ("Online store NPS", "nps-online", 0.4)]
NPS_DAYS = 210            # how far back the survey emails go
NPS_ANSWER_RATE = 0.4
NPS_SUBJECT = "How likely are you to recommend us?"
NPS_COMMENTS = {
    "promoter": ["Always quick to answer and the order arrived a day early.", "Great people to deal with. They know their products.",
                 "Easy to order, fair prices, no surprises.", "Our rep goes out of the way to help us.",
                 "Had a problem with one part and it was replaced the next day.", "Best supplier we work with."],
    "passive": ["Good service, but shipping could be faster.", "Happy overall. Prices have gone up a bit.",
                "Fine experience, the website is a little hard to search.", "Good products. Would like better tracking updates."],
    "detractor": ["Waited two weeks for a part that was listed as in stock.", "Nobody called me back about my quote.",
                  "The invoice was wrong twice.", "Hard to reach anyone by phone.", "Order arrived incomplete."],
}


# a number the CRM accepts (it checks phone numbers; 555 numbers are refused)
AREA_CODES = [212, 312, 415, 416, 512, 604, 617, 647, 720, 905]


def phone_number():
    exchange = random.choice([x for x in range(201, 999) if x != 555 and x % 100 != 11])
    return "+1 %d %03d %04d" % (random.choice(AREA_CODES), exchange, random.randint(0, 9999))


# Email and phone properties hold a list of {value, label} entries (the first is
# the primary). Half the entries get one of the preset labels, and a quarter of
# the contacts get two or three emails and phones instead of one.
EMAIL_LABELS = ["work", "personal"]
PHONE_LABELS = ["cell", "landline", "work"]


def labelled(value, labels):
    return {"value": value, "label": random.choice(labels)} if random.random() < 0.5 else {"value": value}


def entries(make, labels, many=False):
    """make(n) returns the n-th value; values that repeat are dropped."""
    values = []
    for n in range(random.randint(2, 3) if many else 1):
        v = make(n)
        if v not in values:
            values.append(v)
    return [labelled(v, labels) for v in values]


def many_of(count, share=0.25):
    """The indexes (out of count) of the records that get several emails and phones."""
    return set(random.sample(range(count), round(count * share)))


def gaps_of(count, several):
    """Some of the other contacts have no email, no phone, or neither:
    6% email only missing, 6% phone only, 4% both. Returns (no_email, no_phone)."""
    rest = [i for i in range(count) if i not in several]
    random.shuffle(rest)
    a, b, c = round(count * 0.06), round(count * 0.06), round(count * 0.04)
    both = set(rest[:c])
    return both | set(rest[c:c + a]), both | set(rest[c + a:c + a + b])


def leave_gaps(row, i, no_email, no_phone):
    if i in no_email:
        del row["email"]
    if i in no_phone:
        del row["phone"]
    return row


class ApiError(Exception):
    pass


def request(api_key, method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE_URL + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + api_key)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            raw = res.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")
        raise ApiError("%s %s -> %s: %s" % (method, path, err.code, detail))
    except urllib.error.URLError as err:
        raise ApiError("cannot reach %s (%s). Is the API running? (cd api && npm run dev)" % (BASE_URL, err.reason))


# ---- value helpers ----------------------------------------------------------

def sample_pdf(text):
    """A one-page PDF with a line of text, small enough to upload in one go."""
    stream = ("BT /F1 18 Tf 72 720 Td (%s) Tj ET" % text).encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % off for off in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return out


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def past(days=365):
    return NOW - timedelta(days=random.uniform(1, days), minutes=random.randint(0, 1439))


def future(days=120):
    return NOW + timedelta(days=random.uniform(1, days))


def day(dt):
    return dt.strftime("%Y-%m-%d")


def money(lo, hi):
    return round(random.uniform(lo, hi), 2)


def person():
    return random.choice(FIRST), random.choice(LAST)


def call_transcript(direction, us, them):
    """what was said on a call between two people (full names), and how many seconds it took"""
    at, turns = random.uniform(1, 3), []
    for side, text in random.choice(CALL_SCRIPTS[direction]):
        text = text.format(first=them.split(" ")[0], me=us.split(" ")[0])
        turns.append("**%s** (%02d:%02d): %s" % (us if side == "us" else them, at // 60, at % 60, text))
        at += len(text.split()) / 2.6 + random.uniform(0.5, 1.5)  # about 155 words a minute
    return "\n\n".join(turns), round(at + 2)


def sentence(n=8):
    return " ".join(random.choice(WORDS) for _ in range(n)).capitalize() + "."


# ---- generator --------------------------------------------------------------

class Generator:
    def __init__(self, api_key):
        self.key = api_key
        self.ids = {}
        self.associations = []  # (from_object, from_id, to_object, to_id, label_id)
        self.accept_later = []  # quotes accepted after their line items are associated

    def call(self, method, path, body=None):
        return request(self.key, method, path, body)

    def free_form_slug(self, slug):
        found = self.call("POST", "/v1/objects/forms/search", {"filter_groups": [{"filters": [{"property": "slug", "operator": "eq", "value": slug}]}], "limit": 1})
        return "%s-%s" % (slug, RUN) if found["results"] else slug

    def create(self, obj, rows):
        ids = []
        for i in range(0, len(rows), 100):
            chunk = rows[i:i + 100]
            res = self.call("POST", "/v1/objects/%s/batch" % obj,
                            {"mode": "create", "inputs": [{"properties": r} for r in chunk]})
            ids.extend(r["id"] for r in res["results"])
        self.ids[obj] = ids
        print("  %-32s %4d records" % (obj, len(ids)))
        return ids

    def upload(self, name, data):
        start = self.call("POST", "/v1/files/uploads", {"name": name, "size": len(data), "content_type": "application/pdf"})
        req = urllib.request.Request("%s/v1/files/%s/content?offset=0" % (BASE_URL, start["id"]), data=data, method="PUT")
        req.add_header("Authorization", "Bearer " + self.key)
        req.add_header("Content-Type", "application/octet-stream")
        try:
            urllib.request.urlopen(req, timeout=60).read()
        except urllib.error.HTTPError as err:
            raise ApiError("PUT /v1/files/%s/content -> %s: %s" % (start["id"], err.code, err.read().decode(errors="replace")))
        return start["id"]

    def associate(self, from_obj, from_id, to_obj, to_id, label_id=None):
        self.associations.append((from_obj, from_id, to_obj, to_id, label_id))

    def associate_some(self, from_obj, to_obj, lo, hi, label_id=None):
        for fid in self.ids[from_obj]:
            for tid in random.sample(self.ids[to_obj], min(len(self.ids[to_obj]), random.randint(lo, hi))):
                self.associate(from_obj, fid, to_obj, tid, label_id)

    def owners(self):
        return [[u] for u in self.ids["users"]]

    def load_labels(self):
        codes = {o["api_name"]: o["object_type_id"] for o in self.call("GET", "/v1/schema")["results"]}
        labels = {}
        for l in self.call("GET", "/v1/association-labels")["results"]:
            if l["label"]:
                labels[(l["from_object_type"], l["to_object_type"], l["label"])] = l["id"]
        return lambda f, t, name: labels.get((codes[f], codes[t], name))

    def run(self):
        print("Creating records")
        label = self.load_labels()

        # people and organization
        users = []
        for i in range(COUNTS["users"]):
            f, l = person()
            users.append({"name": "%s %s" % (f, l), "first_name": f, "last_name": l,
                          "email": "%s.%s.%s%d@example.com" % (f.lower(), l.lower().replace("-", ""), RUN, i),
                          "status": "active", "timezone": "America/Toronto",
                          # every new user needs a role; View Only is the default every CRM has
                          "role": "View Only"})
        self.create("users", users)
        owner = lambda: random.choice(self.owners())

        self.create("teams", [{"name": n, "description": "%s team" % n} for n in ["Sales", "Support", "Operations"]])
        for uid in self.ids["users"]:
            self.associate("users", uid, "teams", random.choice(self.ids["teams"]), label("users", "teams", "Team"))

        # companies and contacts
        companies = []
        for i in range(COUNTS["companies"]):
            name = "%s %s" % (random.choice(COMPANY_WORDS), random.choice(COMPANY_SUFFIX))
            city, state, country = random.choice(CITIES)
            companies.append({"name": name, "domain": "%s-%s%d.example.com" % (name.lower().replace(" ", ""), RUN, i),
                              "industry": random.choice(INDUSTRIES), "address_city": city, "address_province": state, "address_country": country,
                              "employee_count": random.randint(5, 5000), "annual_revenue": money(2e5, 5e7),
                              "phone": entries(lambda n: phone_number(), PHONE_LABELS),
                              "owner": owner(), "created_at": iso(past(900))})
        self.create("companies", companies)

        # every contact belongs to one company, owned by that company's owner;
        # the work email is at the company's domain
        company_ids = self.ids["companies"]
        company_owner = {cid: row["owner"] for cid, row in zip(company_ids, companies)}
        company_domain = {cid: row["domain"] for cid, row in zip(company_ids, companies)}
        user_email = {uid: row["email"] for uid, row in zip(self.ids["users"], users)}
        contacts, contact_company = [], []
        several = many_of(COUNTS["contacts"])
        no_email, no_phone = gaps_of(COUNTS["contacts"], several)
        for i in range(COUNTS["contacts"]):
            f, l = person()
            co = company_ids[i] if i < len(company_ids) else random.choice(company_ids)
            contact_company.append(co)
            city, state, country = random.choice(CITIES)
            local = "%s.%s.%s%d" % (f.lower(), l.lower().replace("-", ""), RUN, i)
            # the contact's name is worked out from first and last name (read-only)
            contacts.append(leave_gaps({"first_name": f, "last_name": l,
                             "email": entries(lambda n: "%s@%s" % (local, company_domain[co]) if n == 0 else "%s.%d@example.org" % (local, n),
                                              EMAIL_LABELS, i in several),
                             "phone": entries(lambda n: phone_number(), PHONE_LABELS, i in several),
                             "job_title": random.choice(TITLES), "address_city": city, "address_province": state, "address_country": country,
                             "lifecycle_stage": random.choice(["lead", "mql", "sql", "opportunity", "customer"]),
                             "owner": company_owner[co], "created_at": iso(past(700))}, i, no_email, no_phone))
        contact_ids = self.create("contacts", contacts)
        company_of = dict(zip(contact_ids, contact_company))
        contact_row = dict(zip(contact_ids, contacts))
        contact_email = {cid: row["email"][0]["value"] for cid, row in contact_row.items() if "email" in row}
        with_email = [cid for cid in contact_ids if cid in contact_email]
        people_at = {co: [] for co in company_ids}
        for cid in contact_ids:
            people_at[company_of[cid]].append(cid)
            self.associate("contacts", cid, "companies", company_of[cid])
        # a few colleagues associated with each other
        pairs = [p[:2] for p in people_at.values() if len(p) >= 2][:5]
        for a, b in pairs:
            self.associate("contacts", a, "contacts", b)

        def colleagues(cid, lo, hi):
            """cid plus up to hi - 1 others at the same company (at least lo in all when there are enough)."""
            others = [c for c in people_at[company_of[cid]] if c != cid]
            return [cid] + random.sample(others, min(len(others), random.randint(lo, hi) - 1))

        def contact_of(cid):
            """the contact's first name and owner"""
            return contact_row[cid]["first_name"], contact_row[cid]["owner"]

        # products: line items copy a product's name, SKU and price
        products = [{"name": "%s %s" % (p, random.choice(["Pro", "Mini", "XL", "Classic", "Plus"])),
                     "sku": "SKU-%s-%03d" % (RUN.upper(), i), "description": sentence(6),
                     "unit_price": money(5, 900), "active": random.choice(["true", "true", "false"])}
                    for i, p in enumerate(PRODUCTS[:COUNTS["products"]])]
        self.create("products", products)
        active_products = [(pid, p) for pid, p in zip(self.ids["products"], products) if p["active"] == "true"]
        line_rows, line_associations = [], []  # line_associations[i] = (product id, parent object, parent index)

        def pick_lines():
            """1 to 4 (product id, product, quantity, discount) for a deal, order or cart"""
            chosen = random.sample(active_products, min(len(active_products), random.randint(1, 4)))
            return [(pid, p, random.randint(1, 20), random.choice([0, 0, 0, money(5, 50)])) for pid, p in chosen]

        def add_lines(parent, index, picked):
            """queues line items for a parent record and returns their total"""
            total = 0
            for pid, p, qty, discount in picked:
                line_rows.append({"name": p["name"], "sku": p["sku"], "quantity": qty, "unit_price": p["unit_price"], "discount": discount})
                line_associations.append((pid, parent, index))
                total += qty * p["unit_price"] - discount
            return round(total, 2)

        # sales pipeline: one company each, 1 to 3 of its people, amount = its line items
        deals, deal_company, deal_contacts, deal_lines = [], [], [], []
        for n in range(COUNTS["deals"]):
            first = random.choice(contact_ids)
            picked = pick_lines()
            co = company_of[first]
            deal_company.append(co)
            deal_contacts.append(colleagues(first, 1, 3))
            deal_lines.append(picked)
            pname = picked[0][1]["name"]
            deals.append({"name": "%s %s deal" % (companies[company_ids.index(co)]["name"], pname),
                          "amount": add_lines("deals", n, picked), "currency": "USD", "pipeline": "sales",
                          "stage": random.choice(["appointment_scheduled", "qualified", "proposal", "closed_won", "closed_lost"]),
                          "close_date": day(future(180) if random.random() < 0.6 else past(180)), "owner": company_owner[co],
                          "created_at": iso(past(400))})
        deal_ids = self.create("deals", deals)
        deals_of = {cid: [] for cid in contact_ids}
        for did, co, people in zip(deal_ids, deal_company, deal_contacts):
            self.associate("deals", did, "companies", co)
            for cid in people:
                self.associate("deals", did, "contacts", cid)
                deals_of[cid].append(did)

        def maybe_deal(cid):
            """one of the contact's deals, half the time (None when it has none)"""
            return random.choice(deals_of[cid]) if deals_of[cid] and random.random() < 0.5 else None

        ticket_contacts = [colleagues(random.choice(contact_ids), 1, 2) for _ in range(COUNTS["tickets"])]
        self.create("tickets", [{"name": "Issue with %s" % random.choice(PRODUCTS).lower(), "description": sentence(),
                                 "pipeline": "support",
                                 "stage": random.choice(["new", "waiting_on_contact", "waiting_on_us", "closed"]),
                                 "priority": random.choice(["low", "medium", "high"]), "owner": contact_of(people[0])[1],
                                 "created_at": iso(past(200))} for people in ticket_contacts])
        for tid, people in zip(self.ids["tickets"], ticket_contacts):
            for cid in people:
                self.associate("tickets", tid, "contacts", cid)
            self.associate("tickets", tid, "companies", company_of[people[0]])

        services = []
        for _ in range(COUNTS["services"]):
            start = past(300)
            services.append({"name": "%s maintenance plan" % random.choice(PRODUCTS),
                             "description": sentence(), "status": random.choice(["planned", "active", "completed", "cancelled"]),
                             "start_date": day(start), "end_date": day(start + timedelta(days=365)), "owner": owner()})
        self.create("services", services)
        self.associate_some("services", "companies", 1, 1)

        # quotes: one per deal that got as far as a proposal, with the deal's line
        # items; the status follows the deal's stage
        quote_for = {"proposal": ["draft", "sent"], "closed_won": ["accepted"], "closed_lost": ["rejected", "expired"]}
        quoted = [n for n, d in enumerate(deals) if d["stage"] in quote_for][:COUNTS["quotes"]]
        quotes, quote_status = [], []
        for q, n in enumerate(quoted):
            status = random.choice(quote_for[deals[n]["stage"]])
            quote_status.append(status)
            row = {"name": "Quote Q-%s-%03d" % (RUN.upper(), q), "expiration_date": day(future(60)),
                   "amount": add_lines("quotes", q, deal_lines[n]), "currency": "USD"}
            # an accepted quote takes no new line items: it is accepted after they are associated
            if status != "accepted":
                row["status"] = status
            quotes.append(row)
        quote_ids = self.create("quotes", quotes)
        self.accept_later = [qid for qid, st in zip(quote_ids, quote_status) if st == "accepted"]
        for qid, n in zip(quote_ids, quoted):
            self.associate("quotes", qid, "deals", deal_ids[n])
            self.associate("quotes", qid, "contacts", deal_contacts[n][0])

        # invoices: for won deals (any deal when none was won), same lines and amount
        won = [n for n, d in enumerate(deals) if d["stage"] == "closed_won"] or list(range(len(deals)))
        invoiced = [won[i % len(won)] for i in range(COUNTS["invoices"])]
        invoice_status = [random.choice(["draft", "open", "paid", "paid", "void", "uncollectible"]) for _ in invoiced]
        invoices = [{"name": "Invoice %d" % (1000 + i), "invoice_number": "INV-%s-%04d" % (RUN.upper(), i),
                     "status": invoice_status[i], "due_date": day(future(45)),
                     "amount": add_lines("invoices", i, deal_lines[n]), "currency": "USD"}
                    for i, n in enumerate(invoiced)]
        self.create("invoices", invoices)
        invoice_ids = self.ids["invoices"]
        for iid, n in zip(invoice_ids, invoiced):
            self.associate("invoices", iid, "deals", deal_ids[n])
            self.associate("invoices", iid, "companies", deal_company[n])
            self.associate("invoices", iid, "contacts", deal_contacts[n][0])

        # payments: one per open or paid invoice, for its amount, from its contact
        paid = [i for i, st in enumerate(invoice_status) if st in ("open", "paid")][:COUNTS["payments"]]
        self.create("payments", [{"name": "Payment %d" % (5000 + k), "amount": invoices[i]["amount"], "currency": "USD",
                                  "status": "succeeded" if invoice_status[i] == "paid" else random.choice(["pending", "failed"]),
                                  "method": random.choice(["card", "ach", "check", "cash", "other"]), "paid_at": iso(past(120))}
                                 for k, i in enumerate(paid)])
        for pid, i in zip(self.ids["payments"], paid):
            self.associate("payments", pid, "invoices", invoice_ids[i])
            self.associate("payments", pid, "contacts", deal_contacts[invoiced[i]][0])

        cart_people = [random.choice(contact_ids) for _ in range(COUNTS["carts"])]
        self.create("carts", [{"name": "Cart %d" % i, "status": random.choice(["open", "abandoned", "converted"]),
                               "amount": add_lines("carts", i, pick_lines()), "currency": "USD"} for i in range(COUNTS["carts"])])
        for cart, cid in zip(self.ids["carts"], cart_people):
            self.associate("carts", cart, "contacts", cid)

        order_people = [random.choice(contact_ids) for _ in range(COUNTS["orders"])]
        self.create("orders", [{"name": "Order %d" % (7000 + i), "order_number": "ORD-%s-%04d" % (RUN.upper(), i),
                                "status": random.choice(["pending", "processing", "fulfilled", "cancelled"]),
                                "amount": add_lines("orders", i, pick_lines()), "currency": "USD"} for i in range(COUNTS["orders"])])
        for oid, cid in zip(self.ids["orders"], order_people):
            self.associate("orders", oid, "contacts", cid)
            self.associate("orders", oid, "companies", company_of[cid])

        self.create("lines", line_rows)
        for lid, (pid, parent, index) in zip(self.ids["lines"], line_associations):
            self.associate("lines", lid, "products", pid)
            self.associate("lines", lid, parent, self.ids[parent][index])

        # activities: each about one contact (sometimes a colleague too), owned by
        # the contact's owner, and about one of that contact's deals now and then
        user_name = {uid: row["name"] for uid, row in zip(self.ids["users"], users)}
        calls, call_about = [], []
        for _ in range(COUNTS["calls"]):
            cid = random.choice(contact_ids)
            call_about.append((colleagues(cid, 1, 2), maybe_deal(cid)))
            start = past(150)
            secs = random.randint(60, 3600)
            kind, direction = random.choice(["call", "call", "meeting"]), random.choice(["inbound", "outbound"])
            status = random.choice(["completed", "completed", "scheduled", "no_show", "cancelled"])
            said = {}
            if kind == "call" and status == "completed":
                them = "%s %s" % (contact_row[cid]["first_name"], contact_row[cid]["last_name"])
                text, secs = call_transcript(direction, user_name[contact_of(cid)[1][0]], them)
                said = {"transcript": text}
            calls.append({"name": "%s call with %s" % (random.choice(WORDS).capitalize(), contact_of(cid)[0]),
                          "call_type": kind, "direction": direction, "status": status,
                          "started_at": iso(start), "ended_at": iso(start + timedelta(seconds=secs)),
                          "duration_seconds": secs, "body": sentence(12), "owner": contact_of(cid)[1], **said})
        self.create("calls", calls)
        for call, (people, did) in zip(self.ids["calls"], call_about):
            for cid in people:
                self.associate("calls", call, "contacts", cid)
            if did:
                self.associate("calls", call, "deals", did)

        # emails: threads between a contact and the contact's owner; the addresses
        # are theirs, and the email is associated with the people on it and their company
        threads = []
        for t in range(30):
            cid = random.choice(with_email)
            cc = [c for c in colleagues(cid, 1, 2)[1:] if c in contact_email] if random.random() < 0.25 else []
            threads.append((cid, cc, "Re: %s" % random.choice(WORDS)))
        emails = []
        for i in range(COUNTS["emails"]):
            cid, cc, subject = threads[i % len(threads)]
            them, me = contact_email[cid], user_email[contact_of(cid)[1][0]]
            inbound = random.random() < 0.5
            row = {"name": subject, "subject": subject, "body": "<p>Hi %s,</p><p>%s</p>" % (
                       "there" if inbound else contact_of(cid)[0], sentence(20)),
                   "direction": "inbound" if inbound else "outbound",
                   "status": "received" if inbound else random.choice(["sent", "sent", "sent", "bounced"]),
                   "from_address": them if inbound else me, "to_addresses": me if inbound else them,
                   "sent_at": iso(past(150)), "thread_id": "thread-%s-%d" % (RUN, i % len(threads)),
                   "owner": contact_of(cid)[1]}
            if cc:
                row["cc_addresses"] = ", ".join(contact_email[c] for c in cc)
            emails.append(row)
        self.create("emails", emails)
        for i, eid in enumerate(self.ids["emails"]):
            cid, cc, _ = threads[i % len(threads)]
            for c in [cid] + cc:
                self.associate("emails", eid, "contacts", c)
            self.associate("emails", eid, "companies", company_of[cid])

        self.text_messages(contact_row, dict(zip(self.ids["users"], users)))

        def about_contacts(obj, rows_for):
            """creates obj rows, each about one contact (and maybe one of their deals)"""
            about = [random.choice(contact_ids) for _ in range(COUNTS[obj])]
            self.create(obj, [rows_for(cid) for cid in about])
            for rid, cid in zip(self.ids[obj], about):
                self.associate(obj, rid, "contacts", cid)
                did = maybe_deal(cid)
                if did:
                    self.associate(obj, rid, "deals", did)

        about_contacts("notes", lambda cid: {"name": "Note", "body": "**%s**\n\n%s" % (random.choice(WORDS).capitalize(), sentence(15)),
                                             "owner": contact_of(cid)[1], "created_at": iso(past(200))})
        about_contacts("tasks", lambda cid: {"name": "%s with %s" % (random.choice(WORDS).capitalize(), contact_of(cid)[0]),
                                             "task_type": random.choice(["todo", "call", "email"]),
                                             "status": random.choice(["not_started", "in_progress", "waiting", "completed"]),
                                             "priority": random.choice(["low", "medium", "high"]), "due_at": iso(future(30)),
                                             "body": sentence(10), "owner": contact_of(cid)[1]})

        # files and marketing
        # files are made by uploading (their size, type and storage are read-only)
        self.ids["files"] = [self.upload("document-%d.pdf" % i, sample_pdf("Sample document %d" % i)) for i in range(COUNTS["files"])]
        print("  %-32s %4d records" % ("files", len(self.ids["files"])))
        for fid in self.ids["files"]:
            cid = random.choice(contact_ids)
            self.associate("files", fid, "contacts", cid)
            did = maybe_deal(cid)
            if did:
                self.associate("files", fid, "deals", did)

        self.email_marketing(contact_ids, contact_row, contact_email)

        # A form's definition is {"fields": [...], "submit_label", "success_message"}
        # and every field is an object (api/src/forms.ts FormField, the shape
        # create_form takes): a contact property field names its property and
        # is keyed "contact_<property>"; other fields have their own key. A
        # form with contact properties must ask the contact email, required.
        # Records written here are not checked the way the form builder's save
        # is, so a wrong shape (once: property names as plain strings) is
        # stored as it is and gives a published form nobody can open.
        def contact_field(prop, label, required=False):
            return {"name": "contact_%s" % prop, "label": label, "type": "text", "required": required,
                    "property": {"object": "contacts", "name": prop}}

        def own_field(name, label, kind, required=False, options=None):
            field = {"name": name, "label": label, "type": kind, "required": required}
            if options:
                field["options"] = [{"value": v, "label": l} for v, l in options]
            return field

        first, last = contact_field("first_name", "First name", True), contact_field("last_name", "Last name")
        email, phone = contact_field("email", "Email", True), contact_field("phone", "Phone")
        form_specs = [
            ("Contact us", "contact-us", "Questions from the website's contact page", "Send message",
             "Thanks, we will be in touch soon.",
             [first, last, email, phone, own_field("message", "How can we help?", "textarea", True)]),
            ("Request a demo", "request-a-demo", "Asks for a product demo", "Request a demo",
             "Thanks! We will reach out to set up your demo.",
             [first, last, email, phone, contact_field("job_title", "Job title"),
              own_field("team_size", "Team size", "select", False,
                        [("1-10", "1 to 10"), ("11-50", "11 to 50"), ("51-200", "51 to 200"), ("201+", "More than 200")]),
              own_field("goals", "What would you like to see?", "textarea")]),
            ("Newsletter signup", "newsletter-signup", "Signs a contact up for the newsletter", "Sign up",
             "Thanks for signing up!",
             [contact_field("first_name", "First name"), email]),
            ("Event registration", "event-registration", "Registers a contact for an event", "Register",
             "You are registered. See you there!",
             [first, last, email, phone,
              own_field("attendance", "How will you attend?", "select", True, [("in_person", "In person"), ("online", "Online")]),
              own_field("notes", "Anything we should know?", "textarea")]),
        ]

        # complete: every field has a key, a label and a type, choices have
        # options, and a form with contact fields asks the email, required
        def form_complete(fields):
            if not fields or any(not (isinstance(f, dict) and f.get("name") and f.get("label") and f.get("type")) for f in fields):
                return False
            if any(f["type"] in ("select", "multiselect") and not f.get("options") for f in fields):
                return False
            contact = [f for f in fields if (f.get("property") or {}).get("object") == "contacts"]
            return not contact or any(f["property"]["name"] == "email" and f.get("required") for f in contact)

        forms = []
        form_keys = []
        for name, slug, description, submit_label, success, fields in form_specs[:COUNTS["forms"]]:
            # the slug is the form's embed key (<div data-pcrm-form="...">) and is
            # unique: the plain one on an empty CRM, so the sandbox's form pages keep
            # their address after every wipe, else with this run's ending
            forms.append({"name": name, "description": description, "slug": self.free_form_slug(slug),
                          "status": "published" if form_complete(fields) else "draft",
                          "definition": json.dumps({"fields": fields, "submit_label": submit_label, "success_message": success})})
            form_keys.append([f["name"] for f in fields])
        self.create("forms", forms)

        # a submission carries the name and email of the contact it is associated with
        submitters = [random.choice(with_email) for _ in range(COUNTS["form_submissions"])]
        subs = []
        for i, cid in enumerate(submitters):
            row = contact_row[cid]
            at = random.randrange(len(self.ids["forms"]))
            answers = {"contact_first_name": row["first_name"], "contact_last_name": row["last_name"], "contact_email": contact_email[cid]}
            subs.append({"name": "Submission %d" % i, "form_id": self.ids["forms"][at],
                         "submitted_at": iso(past(90)), "page_url": "https://example.com/contact",
                         # keyed by the form's field keys, as a real submission is
                         "submission_values": json.dumps({k: v for k, v in answers.items() if k in form_keys[at]})})
        self.create("form_submissions", subs)
        # only the system associates submissions with their forms (on a real submission),
        # so these keep just their form_id
        for sid, cid in zip(self.ids["form_submissions"], submitters):
            self.associate("form_submissions", sid, "contacts", cid)

        events = []
        for i in range(COUNTS["marketing_events"]):
            start = future(90) if i % 2 else past(90)
            events.append({"name": "%s %s" % (random.choice(["Spring", "Summer", "Fall", "Winter"]), random.choice(["Webinar", "Summit", "Workshop"])),
                           "event_type": random.choice(["webinar", "conference", "workshop", "other"]),
                           "status": "completed" if start < NOW else "planned", "start_at": iso(start),
                           "end_at": iso(start + timedelta(hours=2)), "location": random.choice(CITIES)[0],
                           "description": sentence(10), "external_id": "evt-%s-%d" % (RUN, i)})
        self.create("marketing_events", events)

        self.create("marketing_event_participations", [
            {"name": "Participation %d" % i, "status": random.choice(["registered", "attended", "attended", "no_show", "cancelled"]),
             "registered_at": iso(past(120)), "attendance_seconds": random.randint(0, 7200)}
            for i in range(COUNTS["marketing_event_participations"])])
        for pid in self.ids["marketing_event_participations"]:
            self.associate("marketing_event_participations", pid, "marketing_events", random.choice(self.ids["marketing_events"]))
            self.associate("marketing_event_participations", pid, "contacts", random.choice(self.ids["contacts"]))

        keys = ["viewed_pricing", "started_trial", "downloaded_guide", "visited_portal", "opened_quote"]
        self.create("object_events", [{"name": k.replace("_", " ").capitalize(), "event_key": "%s.%s" % (k, RUN),
                                       "description": "Custom event: %s" % k.replace("_", " ")} for k in keys[:COUNTS["object_events"]]])
        self.create("object_event_occurrences", [
            {"name": "Occurrence %d" % i, "event_key": "%s.%s" % (random.choice(keys), RUN), "occurred_at": iso(past(60)),
             "event_properties": json.dumps({"page": "/pricing", "seconds": random.randint(5, 300)}), "source": "website"}
            for i in range(COUNTS["object_event_occurrences"])])
        for oid in self.ids["object_event_occurrences"]:
            self.associate("object_event_occurrences", oid, "contacts", random.choice(self.ids["contacts"]))
            self.associate("object_event_occurrences", oid, "object_events", random.choice(self.ids["object_events"]))

        self.nps_surveys([{"id": cid, "first_name": contact_row[cid]["first_name"], "email": contact_email[cid],
                           "owner": contact_row[cid]["owner"], "from": user_email[contact_row[cid]["owner"][0]],
                           "created_at": contact_row[cid]["created_at"]} for cid in with_email])
        self.landing_pages()
        self.views()
        self.associate_all()
        self.accept_quotes()

    def run_nps(self):
        """Only the NPS surveys and the custom views, for the contacts already there."""
        print("Adding NPS surveys and views")
        people, after = [], None
        while True:
            body = {"limit": 100, "properties": ["first_name", "email", "owner", "created_at"]}
            if after:
                body["after"] = after
            res = self.call("POST", "/v1/objects/contacts/search", body)
            for r in res["results"]:
                row = r["properties"]
                email = row.get("email")
                if isinstance(email, list):
                    email = email[0]["value"] if email else None
                if email:
                    people.append({"id": r["id"], "first_name": row.get("first_name") or "there", "email": email,
                                   "owner": row.get("owner"), "from": "surveys@example.com", "created_at": row["created_at"]})
            after = ((res.get("paging") or {}).get("next") or {}).get("after")
            if not after:
                break
        self.nps_surveys(people)
        self.views()
        self.associate_all()

    def nps_surveys(self, people):
        """Two published NPS survey forms, the emails that asked contacts for a
        score over the last months, and the answers. Emails and answers are
        saved as past records: nothing is sent. An email carries the survey's
        link, as one a campaign sent does, which is how a send is told apart."""
        forms_before, subs_before = self.ids.get("forms", []), self.ids.get("form_submissions", [])
        emails_before = self.ids.get("emails", [])
        forms = [{"name": name, "slug": self.free_form_slug(slug), "form_type": "nps", "status": "published",
                  "description": "Asks customers how likely they are to recommend us",
                  "definition": json.dumps({
                      "survey": {"type": "nps", "resurvey_days": 90},
                      "fields": [{"name": "score", "type": "rating", "label": "How likely are you to recommend us to a friend or colleague?"},
                                 {"name": "comment", "type": "textarea", "label": "What is the main reason for your score?"},
                                 {"property": {"object": "contacts", "name": "email"}, "label": "Email", "required": True}],
                      "submit_label": "Send", "success_message": "Thank you for your feedback!"})}
                 for name, slug, _ in NPS_FORMS]
        form_ids = self.create("forms", forms)

        emails, email_to, subs, sub_by = [], [], [], []
        for who in people:
            n = random.choices(range(len(NPS_FORMS)), [share for _, _, share in NPS_FORMS])[0]
            slug = forms[n]["slug"]
            created = datetime.fromisoformat(who["created_at"].replace("Z", "+00:00"))
            # a contact added on the day (example records, a fresh import) still gets a history
            start = max(created, NOW - timedelta(days=NPS_DAYS)) if created < NOW - timedelta(days=2) else NOW - timedelta(days=NPS_DAYS)
            at = start + timedelta(days=random.uniform(0, 60))
            mood = random.choices([9.4, 7.6, 4.5], [62, 23, 15])[0]
            while at < NOW - timedelta(hours=1):
                link = "https://example.com/p/form/#%s?t=sample" % slug
                emails.append({"name": NPS_SUBJECT, "subject": NPS_SUBJECT, "direction": "outbound", "status": "sent",
                               "body": '<p>Hi %s,</p><p>Thanks for your recent order. How likely are you to recommend us?</p>'
                                       '<p><a href="%s">Give a score from 0 to 10</a></p>' % (who["first_name"], link),
                               "from_address": who["from"], "to_addresses": who["email"], "sent_at": iso(at), "created_at": iso(at),
                               "owner": who["owner"]})
                email_to.append(who["id"])
                answered = at + timedelta(days=random.uniform(0.02, 4))
                if random.random() < NPS_ANSWER_RATE and answered < NOW:
                    score = max(0, min(10, round(random.gauss(mood, 1.0))))
                    group = "promoter" if score >= 9 else "passive" if score >= 7 else "detractor"
                    comment = random.choice(NPS_COMMENTS[group]) if random.random() < 0.6 else None
                    values = {"score": score}
                    if comment:
                        values["comment"] = comment
                    subs.append({"name": "NPS answer: %d" % score, "form_id": form_ids[n], "submitted_at": iso(answered),
                                 "created_at": iso(answered), "survey_type": "nps", "score": score, "score_group": group,
                                 "comment": comment, "submission_values": json.dumps(values)})
                    sub_by.append(who["id"])
                    at = answered + timedelta(days=random.uniform(90, 110))  # not asked again within 90 days of an answer
                else:
                    at += timedelta(days=random.uniform(40, 70))
        for eid, cid in zip(self.create("emails", emails), email_to):
            self.associate("emails", eid, "contacts", cid)
        for sid, cid in zip(self.create("form_submissions", subs), sub_by):
            self.associate("form_submissions", sid, "contacts", cid)
        # create() keeps only its last batch per object: put the earlier ones back for the total
        self.ids["forms"] = forms_before + self.ids["forms"]
        self.ids["form_submissions"] = subs_before + self.ids["form_submissions"]
        self.ids["emails"] = emails_before + self.ids["emails"]

    def add_to_sidebar(self, slug, below):
        menus = self.call("GET", "/v1/ui/nav/menus")["results"]
        items = next((m["items"] for m in menus if m["scope"] == "default"), [])
        at = [i for i, item in enumerate(items) if item.get("type") == "custom_view" and item.get("slug") == below]
        if at and not any(item.get("slug") == slug for item in items):
            items.insert(at[0] + 1, {"type": "custom_view", "slug": slug})
            self.call("PUT", "/v1/ui/nav/default", {"items": items})

    def views(self):
        existing = {v["slug"] for v in self.call("GET", "/v1/views")["results"]}
        ids = []
        for view in VIEWS:
            if view["slug"] in existing:
                print("  view %-27s skipped, slug already exists" % view["slug"])
                continue
            path = os.path.join(VIEWS_DIR, view["file"])
            body = {k: v for k, v in view.items() if k not in ("file", "below")}
            with open(path + ".tsx", encoding="utf-8") as f:
                body["source"] = f.read()
            with open(path + ".queries.json", encoding="utf-8") as f:
                body["queries"] = json.load(f)
            try:
                ids.append(self.call("POST", "/v1/views", body)["id"])
                self.call("POST", "/v1/views/%s/publish" % view["slug"])
                self.add_to_sidebar(view["slug"], view["below"])
            except ApiError as err:
                print("  could not add the view %s: %s" % (view["slug"], err))
        self.ids["views"] = ids
        print("  %-32s %4d records (published)" % ("views", len(ids)))

    def text_messages(self, contact_row, user_row):
        """Conversations with contacts who have a phone number. They are saved as
        past texts (POST /v1/sms/history, which needs an admin key): nothing is
        sent to anyone. One contact in them has opted out."""
        with_phone = [cid for cid, row in contact_row.items() if "phone" in row]
        chosen = random.sample(with_phone, min(len(with_phone), COUNTS["text_conversations"]))
        messages = []
        for n, cid in enumerate(chosen):
            row = contact_row[cid]
            names = {"first": row["first_name"], "me": user_row[row["owner"][0]]["first_name"]}
            talk = list(CONVERSATIONS[n % len(CONVERSATIONS)])
            if n == 0:
                talk.append(("them", "STOP"))
            # ends at least a few hours ago: each reply comes 1 to 40 minutes later
            at = past(60)
            for who, words in talk:
                text = {"contact_id": cid, "contact_number": row["phone"][0]["value"], "body": words.format(**names),
                        "direction": "outbound" if who == "us" else "inbound", "sent_at": iso(at)}
                # a text nobody answered did not always arrive
                if len(talk) == 1 and random.random() < 0.5:
                    text.update(status="failed", error=TEXT_FAILED)
                messages.append(text)
                at += timedelta(minutes=random.uniform(1, 40))
        ids = []
        try:
            for i in range(0, len(messages), 100):
                ids.extend(r["id"] for r in self.call("POST", "/v1/sms/history", {"messages": messages[i:i + 100]})["results"])
            if chosen:
                self.call("PATCH", "/v1/objects/contacts/%s" % chosen[0], {"properties": {"sms_opt_out": "true"}})
        except ApiError as err:
            print("  could not add the text messages (they need an admin key): %s" % err)
        self.ids["sms_messages"] = ids
        print("  %-32s %4d records" % ("sms_messages", len(ids)))

    def email_marketing(self, contact_ids, contact_row, contact_email):
        """Email templates, two contact lists and draft campaigns that use them
        (none is sent: sending is an admin's call on the campaign's page)."""
        def html(*paragraphs):
            cells = "".join('<p style="margin:0 0 16px;font:16px/1.5 Arial,Helvetica,sans-serif;color:#1f2937">%s</p>' % p
                            for p in paragraphs)
            return ('<table role="presentation" width="100%%" cellpadding="0" cellspacing="0"><tr><td align="center">'
                    '<table role="presentation" width="600" cellpadding="24" cellspacing="0"><tr><td>%s</td></tr></table>'
                    '</td></tr></table>' % cells)

        hi = 'Hi {{ contact.first_name | default: "there" }},'
        sign = "{{ owner.first_name | default: \"The team\" }}"
        templates = [
            {"name": "Welcome", "subject": "Welcome aboard, {{ contact.first_name | default: \"friend\" }}",
             "body": html(hi, "Thanks for getting in touch. Here is what happens next: we will set up a short call to learn "
                          "what you need, then send a plan with pricing.", "Talk soon,<br>" + sign)},
            {"name": "Monthly newsletter", "subject": "What's new this month",
             "body": html(hi, "This month: faster reports, a new mobile layout and two customer stories worth reading.",
                          "As always, reply to this email if you have questions.", sign)},
            {"name": "Product update", "subject": "New: shared dashboards",
             "body": html(hi, "Shared dashboards are here. Build a view once and share it with your whole team, "
                          "{{ company.name | default: \"your team\" }} included.", sign)},
            {"name": "Webinar invite", "subject": "Join our live demo next week",
             "body": html(hi, "We are running a 30 minute live demo next Thursday, with time for questions at the end.",
                          "Save your seat by replying to this email.", sign)},
            {"name": "Renewal reminder", "subject": "Your plan renews soon",
             "body": html(hi, "Your plan renews at the end of next month. Nothing to do if you are happy; "
                          "reply if you would like to change anything first.", sign)},
        ]
        tids = dict(zip([t["name"] for t in templates], self.create("email_templates", templates)))

        customers = [c for c in contact_ids if contact_row[c]["lifecycle_stage"] == "customer" and c in contact_email]
        lists = [{"name": "Customers", "list_object": "contacts", "list_type": "static",
                  "description": "Contacts who are customers (added by the sample data)"},
                 {"name": "Leads and MQLs", "list_object": "contacts", "list_type": "dynamic", "refresh_schedule": "hourly",
                  "description": "Every lead or marketing qualified lead",
                  "definition": json.dumps({"match": "all", "groups": [{"conditions": [
                      {"property": "lifecycle_stage", "operator": "in", "values": ["lead", "mql"]}]}]})}]
        customers_list, leads_list = self.create("lists", lists)
        if customers:
            self.call("POST", "/v1/lists/%s/members" % customers_list, {"ids": customers})

        campaigns = [{"name": "Customer newsletter, %s" % NOW.strftime("%B"), "preheader": "Faster reports and two customer stories"},
                     {"name": "Lead nurture", "preheader": "What happens after you get in touch"},
                     {"name": "Shared dashboards launch", "preheader": "Build a view once, share it with everyone"},
                     {"name": "Live demo invite", "preheader": "30 minutes, next Thursday"}]
        newsletter, nurture, launch, demo = self.create("email_campaigns", campaigns)
        self.associate("email_templates", tids["Monthly newsletter"], "email_campaigns", newsletter)
        self.associate("email_campaigns", newsletter, "lists", customers_list)
        self.associate("email_templates", tids["Welcome"], "email_campaigns", nurture)
        self.associate("email_campaigns", nurture, "lists", leads_list)
        self.associate("email_templates", tids["Product update"], "email_campaigns", launch)
        self.associate("email_campaigns", launch, "lists", customers_list)
        self.associate("email_templates", tids["Webinar invite"], "email_campaigns", demo)
        self.associate("email_campaigns", demo, "lists", leads_list)
        self.associate("email_campaigns", demo, "lists", customers_list)

        def first_step(cid):
            step = self.call("GET", "/v1/email/campaigns/%s/steps" % cid)["steps"][0]
            return step["id"], step["variants"][0]["id"]

        try:
            # lead nurture: a webinar invite two weeks later to those who did not open the welcome
            step1, _ = first_step(nurture)
            self.call("POST", "/v1/email/campaigns/%s/steps" % nurture,
                      {"scheduled_at": iso(NOW + timedelta(days=14)), "audience": "not_opened", "audience_step_id": step1,
                       "variants": [{"template_id": tids["Webinar invite"]}]})
            # launch: an A/B test of two subject lines on the first email
            step1, variant_a = first_step(launch)
            self.call("PATCH", "/v1/email/campaigns/%s/steps/%s" % (launch, step1),
                      {"test_percent": 20, "test_wait_minutes": 240, "win_metric": "opens",
                       "variants": [{"id": variant_a, "subject": "New: shared dashboards"},
                                    {"subject": "Share one view with your whole team"}]})
            print("  %-32s %4s" % ("campaign emails", "ok"))
        except ApiError as err:
            print("  could not set up the campaign emails: %s" % err)

    def accept_quotes(self):
        """Quotes for won deals are accepted once their line items are associated."""
        for qid in self.accept_later:
            try:
                self.call("PATCH", "/v1/objects/quotes/%s" % qid, {"properties": {"status": "accepted"}})
            except ApiError as err:
                print("  could not accept quote %s: %s" % (qid, err))
        print("  %-32s %4d accepted" % ("quotes", len(self.accept_later)))

    def landing_pages(self):
        existing = {p["slug"] for p in self.call("GET", "/v1/landing-pages")["results"]}
        ids = []
        for page in LANDING_PAGES:
            if page["slug"] in existing:
                print("  landing page %-19s skipped, slug already exists" % page["slug"])
                continue
            with open(os.path.join(LANDING_PAGES_DIR, page["file"]), encoding="utf-8") as f:
                html = f.read()
            body = {k: v for k, v in page.items() if k != "file"}
            body["html"] = html
            ids.append(self.call("POST", "/v1/landing-pages", body)["id"])
            self.call("POST", "/v1/landing-pages/%s/publish" % page["slug"])
        self.ids["landing_pages"] = ids
        print("  %-32s %4d records (published)" % ("landing_pages", len(ids)))

    def associate_all(self):
        print("Creating %d associations" % len(self.associations))

        def one(association):
            from_obj, from_id, to_obj, to_id, label_id = association
            body = {"label_id": label_id} if label_id else {}
            try:
                self.call("PUT", "/v1/objects/%s/%s/associations/%s/%s" % (from_obj, from_id, to_obj, to_id), body)
                return None
            except ApiError as err:
                return str(err)

        with ThreadPoolExecutor(max_workers=8) as pool:
            errors = [e for e in pool.map(one, self.associations) if e]
        print("  %d created, %d failed" % (len(self.associations) - len(errors), len(errors)))
        for e in errors[:5]:
            print("  failed:", e)


def pause_notifications(api_key):
    """Turns notification emails off for the run. While they are off the CRM
    queues none, so nothing is sent later either. Returns whether it turned
    them off (and so must turn them back on)."""
    try:
        sender = (request(api_key, "GET", "/v1/notifications/settings") or {}).get("sender")
    except ApiError as err:
        return ask_to_continue("Cannot read the notification email settings (%s)." % err)
    if not sender or not sender.get("enabled"):
        print("Notification emails are already off.")
        return False
    try:
        request(api_key, "PUT", "/v1/notifications/settings", {"enabled": False})
    except ApiError as err:
        return ask_to_continue("Cannot turn notification emails off (%s)." % err)
    print("Notification emails turned off for this run.")
    return True


def resume_notifications(api_key):
    try:
        request(api_key, "PUT", "/v1/notifications/settings", {"enabled": True})
        print("Notification emails turned back on.")
    except ApiError as err:
        print("Could not turn notification emails back on (%s). Turn them on in Settings > Notification emails." % err)


def ask_to_continue(problem):
    print(problem)
    print("Sample users would get invite and task emails.")
    if input("Continue anyway? [y/N] ").strip().lower() != "y":
        sys.exit(1)
    return False


def main():
    if sys.argv[1:] not in ([], ["nps"]):
        sys.exit("usage: generate_sample_data.py [nps]")
    print("ProfitPad CRM sample data -> %s" % BASE_URL)
    api_key = os.environ.get("PCRM_API_KEY", "").strip() or getpass.getpass("API key (input hidden): ").strip()
    if not api_key:
        print("No API key entered.")
        sys.exit(1)
    try:
        request(api_key, "GET", "/v1/schema")
    except ApiError as err:
        print("\nStopped: %s" % err)
        sys.exit(1)
    paused = pause_notifications(api_key)
    try:
        gen = Generator(api_key)
        if sys.argv[1:] == ["nps"]:
            gen.run_nps()
        else:
            gen.run()
    except ApiError as err:
        print("\nStopped: %s" % err)
        sys.exit(1)
    finally:
        if paused:
            resume_notifications(api_key)
    total = sum(len(v) for v in gen.ids.values())
    print("\nDone: %d records across %d objects (run tag %s)." % (total, len(gen.ids), RUN))


if __name__ == "__main__":
    main()
