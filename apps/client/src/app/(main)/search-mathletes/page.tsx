import { mockSearchUsers } from "@/lib/mock";
import SearchFriendsPage from "@/pages-x/searchfriends";

export default function search() {
  return <SearchFriendsPage results={mockSearchUsers} />;
}
