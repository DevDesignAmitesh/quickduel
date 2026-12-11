import { FaHome, FaUser, FaUserFriends } from "react-icons/fa";
import type { SideBarProps } from "./types";

/** Left nav; `{me}` is replaced with the signed-in username. */
export const sidebarData: SideBarProps[] = [
  { label: "Home", href: "/home", icon: FaHome },
  { label: "Friends", href: "/friends", icon: FaUserFriends },
  { label: "Profile", href: "/profile/{me}", icon: FaUser },
];
