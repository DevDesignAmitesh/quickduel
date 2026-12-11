"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { sidebarData } from "@/lib/data";
import { useAuth } from "@/providers/auth-provider";

export const LeftSideBar = () => {
  const pathname = usePathname();
  const { user } = useAuth();

  return (
    <nav className="fixed inset-x-0 bottom-0 z-30 border-t-[3px] border-ink bg-cream px-3 py-2 lg:static lg:w-48 lg:shrink-0 lg:border-t-0 lg:border-r-[3px] lg:bg-transparent lg:p-4">
      <div className="flex justify-around gap-2 lg:flex-col lg:justify-start">
        {sidebarData.map(({ label, href, icon: Icon }) => {
          const to = href.replace("{me}", encodeURIComponent(user?.username ?? ""));
          const active = pathname === to || pathname.startsWith(`${to}/`);
          return (
            <Link
              key={href}
              href={to}
              className={`flex items-center gap-2.5 rounded-brut-sm border-2 px-3 py-2.5 text-sm font-bold transition-colors ${
                active ? "border-ink bg-brand-yellow shadow-brut-sm" : "border-transparent hover:border-ink hover:bg-paper"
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
