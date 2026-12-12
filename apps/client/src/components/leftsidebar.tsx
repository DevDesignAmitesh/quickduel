"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { sidebarData } from "@/lib/data";
import { useAuth } from "@/providers/auth-provider";

export const LeftSideBar = () => {
  const pathname = usePathname();
  const { user } = useAuth();

  return (
    <nav className="fixed inset-x-3 bottom-3 z-30 lg:static lg:w-52 lg:shrink-0 lg:p-4 lg:pr-0">
      <div className="glass flex justify-around gap-1 rounded-full p-1.5 lg:flex-col lg:justify-start lg:rounded-3xl lg:p-2">
        {sidebarData.map(({ label, href, icon: Icon }) => {
          const to = href.replace("{me}", encodeURIComponent(user?.username ?? ""));
          const active = pathname === to || pathname.startsWith(`${to}/`);
          return (
            <Link
              key={href}
              href={to}
              className={`flex items-center gap-2.5 rounded-full px-4 py-2.5 text-sm font-semibold transition-colors ${
                active ? "bg-ink text-white shadow-soft" : "text-ink/70 hover:bg-white hover:text-ink"
              }`}
            >
              <Icon />
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
};
