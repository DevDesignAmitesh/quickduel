import { FaHome, FaUser } from "react-icons/fa";
import { SideBarProps } from "./types";
import { IoMdSettings } from "react-icons/io";

export const sidebarData: Array<SideBarProps> = [
  {
    label: "Home",
    href: "/home",
    icon: FaHome,
  },
  {
    label: "Friends",
    href: "/friends",
    icon: FaUser,
  },
  {
    label: "Settings",
    href: "/settings",
    icon: IoMdSettings,
  },
];
