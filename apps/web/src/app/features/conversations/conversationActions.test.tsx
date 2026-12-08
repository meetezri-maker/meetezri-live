/**
 * Rename / Delete from the Conversations history column — in-memory preview service only
 * (no network, no AI, nothing persisted).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DESKTOP_QUERY, WIDE_DESKTOP_QUERY } from "./hooks/useMediaQuery";
import { MOCK_REPLY_TEXT } from "./mockConversationService";
import { renderConversations, stubMatchMedia, testService } from "./testUtils";

vi.setConfig({ testTimeout: 20000 });
const SLOW = { timeout: 8000 };

afterEach(() => {
  vi.unstubAllGlobals();
});

// `hidden: true`: while a modal dialog is open, the page behind it is aria-hidden (by design).
const historyList = () => screen.getByRole("list", { name: "Conversation history", hidden: true });
const rowTitles = () =>
  within(historyList())
    .getAllByRole("listitem", { hidden: true })
    .map((li) => li.querySelector("a")?.textContent ?? "");
const location = () => screen.getByTestId("location").textContent;

async function openMenu(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(screen.getByRole("button", { name: `More options for ${title}` }));
  return screen.findByRole("menu");
}

async function openRename(user: ReturnType<typeof userEvent.setup>, title: string) {
  const menu = await openMenu(user, title);
  await user.click(within(menu).getByRole("menuitem", { name: "Rename" }));
  return screen.findByRole("dialog", { name: "Rename conversation" });
}

async function openDelete(user: ReturnType<typeof userEvent.setup>, title: string) {
  const menu = await openMenu(user, title);
  await user.click(within(menu).getByRole("menuitem", { name: "Delete" }));
  return screen.findByRole("alertdialog", { name: "Delete conversation?" });
}

describe("Row menu", () => {
  it("shows a labelled three-dot menu on every saved conversation, with Rename and Delete", async () => {
    const user = userEvent.setup();
    renderConversations();
    const rows = within(historyList()).getAllByRole("listitem");
    for (const row of rows) {
      expect(within(row).getByRole("button", { name: /^More options for / })).toBeInTheDocument();
    }
    const menu = await openMenu(user, "A Lighter Mind");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rename", "Delete"]);
  });

  it("opening the menu does not open the conversation", async () => {
    const user = userEvent.setup();
    renderConversations();
    await openMenu(user, "A Lighter Mind");
    expect(location()).toBe("/app/conversations");
  });

  it("is keyboard operable: Enter opens the menu, arrows move, Escape closes", async () => {
    const user = userEvent.setup();
    renderConversations();
    const trigger = screen.getByRole("button", { name: "More options for A Lighter Mind" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });
});

describe("Rename", () => {
  it("prefills the current title, saves a trimmed title and updates the sidebar immediately", async () => {
    const user = userEvent.setup();
    const { service } = renderConversations();
    const dialog = await openRename(user, "A Lighter Mind");
    const input = within(dialog).getByRole("textbox", { name: "Title" });
    expect(input).toHaveValue("A Lighter Mind");

    await user.clear(input);
    await user.type(input, "   Evening   reflections  ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename conversation" })).toBeNull());
    expect(rowTitles()[0]).toContain("Evening reflections");
    expect(service.getSnapshot().conversations[0]).toMatchObject({ id: "preview-1", title: "Evening reflections" });
    // Companion and history untouched.
    expect(service.getSnapshot().conversations[0].companionKey).toBe("Maya Chen");
  });

  it("saves with Enter", async () => {
    const user = userEvent.setup();
    renderConversations();
    const dialog = await openRename(user, "A Lighter Mind");
    const input = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "Keyboard title{Enter}");
    await waitFor(() => expect(rowTitles()[0]).toContain("Keyboard title"));
  });

  it("Cancel (and Escape) keep the old title", async () => {
    const user = userEvent.setup();
    renderConversations();
    let dialog = await openRename(user, "A Lighter Mind");
    await user.clear(within(dialog).getByRole("textbox", { name: "Title" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), "Discarded");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename conversation" })).toBeNull());
    expect(rowTitles()[0]).toContain("A Lighter Mind");

    dialog = await openRename(user, "A Lighter Mind");
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toHaveValue("A Lighter Mind"); // no stale draft
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), " more");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename conversation" })).toBeNull());
    expect(rowTitles()[0]).toContain("A Lighter Mind");
  });

  it("rejects an empty title with an accessible error and keeps the dialog open", async () => {
    const user = userEvent.setup();
    renderConversations();
    const dialog = await openRename(user, "A Lighter Mind");
    const input = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "    ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter a title.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(rowTitles()[0]).toContain("A Lighter Mind");
  });

  it("rejects a title over 80 characters and shows the count", async () => {
    const user = userEvent.setup();
    renderConversations();
    const dialog = await openRename(user, "A Lighter Mind");
    const input = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.click(input);
    await user.paste("x".repeat(81));
    expect(within(dialog).getByText("81/80")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Titles can be up to 80 characters.");
    expect(rowTitles()[0]).toContain("A Lighter Mind");
  });

  it("keeps the previous title and shows the error when saving fails", async () => {
    const user = userEvent.setup();
    renderConversations("/app/conversations", testService({ shouldFailMutation: (kind) => kind === "rename" }));
    const dialog = await openRename(user, "A Lighter Mind");
    const input = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "Will fail");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("couldn’t rename");
    expect(screen.getByRole("dialog", { name: "Rename conversation" })).toBeInTheDocument();
    expect(rowTitles()[0]).toContain("A Lighter Mind");
  });

  it("renaming the open thread keeps it open with its messages", async () => {
    const user = userEvent.setup();
    const { service } = renderConversations("/app/conversations/preview-1");
    const messagesBefore = service.getSnapshot().messagesById["preview-1"];
    const firstUser = messagesBefore.find((m) => m.role === "user")!;
    const dialog = await openRename(user, "A Lighter Mind");
    await user.clear(within(dialog).getByRole("textbox", { name: "Title" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), "Renamed thread{Enter}");
    const thread = await screen.findByRole("region", { name: "Conversation with Tessa: Renamed thread" });
    expect(within(thread).getByText(firstUser.content)).toBeInTheDocument();
    expect(service.getSnapshot().messagesById["preview-1"]).toBe(messagesBefore);
    expect(location()).toBe("/app/conversations/preview-1");
  });

  it("a manual title is never overwritten by the automatic first-message title", async () => {
    const service = testService({ seeded: false });
    const created = await service.createConversation({ companionKey: "Alex" });
    await service.renameConversation(created.id, "My own title");
    await service.sendMessage({ conversationId: created.id, content: "this would normally become the title" });
    expect(service.getSnapshot().conversations[0].title).toBe("My own title");

    // Control: without a rename, the first message still names the conversation.
    const other = await service.createConversation({ companionKey: "Alex" });
    await service.sendMessage({ conversationId: other.id, content: "sleep has been hard" });
    expect(service.getSnapshot().conversations.find((c) => c.id === other.id)?.title).toBe("Sleep has been hard");
  });
});

describe("Delete", () => {
  it("asks for confirmation and explains the delete is permanent; Cancel keeps it", async () => {
    const user = userEvent.setup();
    renderConversations();
    const dialog = await openDelete(user, "A Lighter Mind");
    expect(dialog).toHaveTextContent("“A Lighter Mind” and all of its messages will be permanently deleted. This can’t be undone.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(historyList()).getAllByRole("listitem")).toHaveLength(5);
  });

  it("Escape cancels the confirmation", async () => {
    const user = userEvent.setup();
    renderConversations();
    await openDelete(user, "A Lighter Mind");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(historyList()).getAllByRole("listitem")).toHaveLength(5);
  });

  it("deletes only the chosen conversation and its messages after confirmation", async () => {
    const user = userEvent.setup();
    const { service } = renderConversations();
    const before = service.getSnapshot();
    const target = before.conversations[1];
    const dialog = await openDelete(user, target.title);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(within(historyList()).getAllByRole("listitem")).toHaveLength(4));
    const after = service.getSnapshot();
    expect(after.conversations.map((c) => c.id)).toEqual(before.conversations.filter((c) => c.id !== target.id).map((c) => c.id));
    expect(after.messagesById[target.id]).toBeUndefined();
    for (const c of after.conversations) expect(after.messagesById[c.id]).toEqual(before.messagesById[c.id]);
    expect(location()).toBe("/app/conversations");
  });

  it("deleting the open thread returns to the empty Conversations state", async () => {
    const user = userEvent.setup();
    renderConversations("/app/conversations/preview-1");
    expect(screen.getByRole("region", { name: /Conversation with Tessa/ })).toBeInTheDocument();
    const dialog = await openDelete(user, "A Lighter Mind");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(location()).toBe("/app/conversations"));
    expect(screen.queryByRole("region", { name: /Conversation with Tessa/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Start a Conversation" })).toBeInTheDocument();
    expect(screen.queryByText(/isn’t available/)).toBeNull();
  });

  it("deleting the last conversation shows the empty list", async () => {
    const user = userEvent.setup();
    const service = testService({ seeded: false });
    await service.createConversation({ companionKey: "Bianca" });
    renderConversations("/app/conversations", service);
    const dialog = await openDelete(user, "New chat with Bianca");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("No conversations yet")).toBeInTheDocument();
  });

  it("a pending reply can never restore a deleted conversation", async () => {
    const user = userEvent.setup();
    const service = testService({ replyDelayMs: 400 });
    renderConversations("/app/conversations/preview-1", service);
    const thread = screen.getByRole("region", { name: /Conversation with Tessa/ });
    await user.type(within(thread).getByRole("textbox", { name: "Message Tessa" }), "still typing back{Enter}");
    expect(service.getSnapshot().typingIds).toContain("preview-1");

    const dialog = await openDelete(user, "A Lighter Mind");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(location()).toBe("/app/conversations"));

    // Past the simulated reply time: nothing comes back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    const snap = service.getSnapshot();
    expect(snap.conversations.some((c) => c.id === "preview-1")).toBe(false);
    expect(snap.messagesById["preview-1"]).toBeUndefined();
    expect(snap.typingIds).not.toContain("preview-1");
    expect(screen.queryByText(MOCK_REPLY_TEXT)).toBeNull();
  });

  it("keeps the conversation and shows the error when deleting fails", async () => {
    const user = userEvent.setup();
    renderConversations("/app/conversations/preview-1", testService({ shouldFailMutation: (kind) => kind === "delete" }));
    const dialog = await openDelete(user, "A Lighter Mind");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("couldn’t delete");
    expect(rowTitles()).toHaveLength(5);
    expect(screen.getByRole("region", { name: /Conversation with Tessa/, hidden: true })).toBeInTheDocument();
    expect(location()).toBe("/app/conversations/preview-1");
  });
});

describe("Responsive", () => {
  it("mobile: the list screen offers the menu and both dialogs", async () => {
    stubMatchMedia({}); // < 1024: no desktop queries match
    const user = userEvent.setup();
    renderConversations();
    const dialog = await openRename(user, "A Lighter Mind");
    await user.clear(within(dialog).getByRole("textbox", { name: "Title" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), "Phone title{Enter}");
    await waitFor(() => expect(rowTitles()[0]).toContain("Phone title"));
    const confirm = await openDelete(user, "Phone title");
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(within(historyList()).getAllByRole("listitem")).toHaveLength(4));
  });

  it("wide desktop: deleting the open thread keeps the history column", async () => {
    stubMatchMedia({ [WIDE_DESKTOP_QUERY]: true, [DESKTOP_QUERY]: true });
    const user = userEvent.setup();
    const { service } = renderConversations("/app/conversations/preview-2");
    const title = service.getSnapshot().conversations.find((c) => c.id === "preview-2")!.title;
    const dialog = await openDelete(user, title);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(location()).toBe("/app/conversations"));
    expect(screen.getByRole("list", { name: "Conversation history" })).toBeInTheDocument();
  }, 20000);
});
