import { AuthGate } from "@/components/authgate";
import { HomeHeader } from "@/components/homeheader";
import { LeftSideBar } from "@/components/leftsidebar";
import { RightSideBar } from "@/components/rightsidebar";

export default function MainLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGate>
      <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col">
        <HomeHeader />
        <div className="flex flex-1 flex-col pb-20 lg:flex-row lg:pb-0">
          <LeftSideBar />
          <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
          <RightSideBar />
        </div>
      </div>
    </AuthGate>
  );
}
