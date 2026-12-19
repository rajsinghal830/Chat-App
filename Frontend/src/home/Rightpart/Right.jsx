import Chatuser from "./Chatuser";
import MessageSearch from "./MessageSearch";
import Messages from "./Messages";
import Typesend from "./Typesend";
import { useState } from "react";
import useChatStore from "../../statemanage/useConversation.js";

function Right() {
  const selectedConversation = useChatStore(
    (state) => state.selectedConversation
  );
  const [searchOpen, setSearchOpen] = useState(false);

  if (!selectedConversation) {
    return (
      <section
        aria-label="Conversation"
        className="hidden min-w-0 flex-1 items-center justify-center bg-slate-900 p-8 text-center text-gray-400 md:flex"
      >
        <div>
          <h2 className="text-xl font-semibold text-gray-200">
            Your messages
          </h2>
          <p className="mt-2 max-w-sm text-sm">
            Select a conversation from the list to view messages and start
            chatting.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label={`Conversation with ${
        selectedConversation.fullname || selectedConversation.email || "user"
      }`}
      className="flex min-w-0 flex-1 flex-col bg-slate-900"
    >
      <Chatuser
        searchOpen={searchOpen}
        onToggleSearch={() => setSearchOpen((open) => !open)}
      />
      {searchOpen && (
        <MessageSearch
          peerId={selectedConversation._id}
          peerName={selectedConversation.fullname || selectedConversation.email || "user"}
          onClose={() => setSearchOpen(false)}
        />
      )}
      <Messages />
      <Typesend />
    </section>
  );
}

export default Right;
