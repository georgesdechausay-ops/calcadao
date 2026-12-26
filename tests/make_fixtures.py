"""Builds test packages with Anki's own library: pip install anki; python make_fixtures.py"""
import os, tempfile
from anki.collection import Collection, ExportAnkiPackageOptions, DeckIdLimit
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
d = tempfile.mkdtemp(); col = Collection(os.path.join(d, "c.anki2"))
did = col.decks.id("Português::Básico")
open(os.path.join(d, "maçã.mp3"), "wb").write(b"ID3fake-audio")
snd = col.media.add_file(os.path.join(d, "maçã.mp3"))
def add(model, *f):
    n = col.new_note(col.models.by_name(model))
    for i, v in enumerate(f): n.fields[i] = v
    col.add_note(n, did); return n
a = add("Basic", f"a maçã [sound:{snd}]", "the <b>apple</b>")
add("Basic (and reversed card)", "a rua", "the street")
add("Cloze", "Eu {{c1::moro::verb}} em {{c2::São Paulo}}.", "extra")
c = a.cards()[0]; col.sched.set_due_date([c.id], "5"); c.load(); c.ivl = 20; c.factor = 2300; c.reps = 4; col.update_card(c)
for legacy in (True, False):
    col.export_anki_package(out_path=os.path.join(out, "legacy.apkg" if legacy else "modern.apkg"),
        options=ExportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True, with_media=True, legacy=legacy), limit=DeckIdLimit(did))
