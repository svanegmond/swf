// A template for a collection: a notes list over one file, notes/notes.jsonl (one JSON line per note). Copy it, rename the
// operations, and change what they read. The module declares the collection; the Navigator shows it as a list of cards, and
// the detail of a note as blocks. The same operations are agent tools, so a person and an agent change the same notes.
//   notes_list    read    the cards (collection `list`)
//   notes_get     read    one note as blocks (collection `get`)
//   notes_add     write   add a note (the "+ note" action)
//   notes_delete  write   delete a note; destructive, so its action carries a confirm
// A `watch` glob makes an edit to the file (by anyone) refresh the view; host.collections.changed(id, item?) does the same
// when a module changes something no file shows.
const FILE = "notes/notes.jsonl";

export default (sdk) => {
  const { host } = sdk;
  const { str } = sdk.schema;

  const load = () => {
    try {
      return host.files.read(FILE).content.toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  const save = (notes) => host.files.write(FILE, Buffer.from(notes.map((note) => JSON.stringify(note)).join("\n") + (notes.length ? "\n" : "")));
  const first = (text) => text.split("\n")[0].slice(0, 60);

  host.operation({
    name: "notes_list",
    replay: "safe",
    description: "The notes, newest first, as collection cards.",
    args: {},
    run: () => {
      const notes = load().reverse();
      return {
        header: { title: "Notes", pills: [{ label: `${notes.length} notes`, tone: "neutral" }] },
        cards: notes.map((note) => ({ id: note.id, title: first(note.text), summary: note.at })),
      };
    },
  });
  host.operation({
    name: "notes_get",
    replay: "safe",
    description: "One note as collection blocks.",
    args: { item: str({ description: "Note id" }) },
    run: (args) => {
      const note = load().find((each) => each.id === args.item);
      if (!note) throw new Error(`no note ${args.item}`);
      return {
        header: { title: first(note.text), actions: [{ id: "delete", label: "Delete", tone: "danger", operation: "notes_delete", args: { id: "$item" }, confirm: "Delete this note?" }] },
        updatedAt: note.at,
        blocks: [{ kind: "markdown", markdown: note.text }],
      };
    },
  });
  host.operation({
    name: "notes_add",
    description: "Add a note.",
    args: { text: str({ description: "The note, markdown" }) },
    run: (args) => {
      const notes = load();
      const note = { id: String(Date.now()), text: args.text, at: new Date().toISOString() };
      save([...notes, note]);
      return { id: note.id };
    },
  });
  host.operation({
    name: "notes_delete",
    destructive: true,
    description: "Delete a note.",
    args: { id: str({ description: "Note id" }) },
    run: (args) => {
      const notes = load();
      if (!notes.some((each) => each.id === args.id)) throw new Error(`no note ${args.id}`);
      save(notes.filter((each) => each.id !== args.id));
      host.collections.changed("notes", args.id); // the file's watch refreshes the list; this tells an open detail its item is gone
      return { deleted: args.id };
    },
  });

  return {
    name: "notes",
    title: "Notes",
    description: "A template: a notes collection over notes/notes.jsonl.",
    extension: sdk.defineExtension({ name: "notes" }),
    collections: [
      {
        id: "notes",
        title: "Notes",
        icon: "file",
        list: "notes_list",
        get: "notes_get",
        watch: [FILE],
        actions: [{ id: "add", label: "+ note", tone: "accent", operation: "notes_add", args: "free" }],
      },
    ],
  };
};
