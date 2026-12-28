export const metadata = { title: "404: This page could not be found." };

/** Next's own page follows only the computer. This one also follows the light or dark choice saved here. */
export default function NotFound() {
  return (
    <main className="flex h-screen items-center justify-center">
      <h1 className="mr-5 border-r border-foreground/30 pr-[23px] text-2xl leading-[49px] font-medium tracking-normal">404</h1>
      <p className="leading-[49px]">This page could not be found.</p>
    </main>
  );
}
