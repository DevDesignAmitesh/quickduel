import { mockFriends } from "@/lib/mock";
import FriendsPage from "@/pages-x/friendspage";

export default function friends() {
  return <FriendsPage friends={mockFriends} />;
}
