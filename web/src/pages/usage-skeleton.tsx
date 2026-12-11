import { Card } from "../components/ui";
import type { Tab } from "./usage-shared";

export const historyGrid = "grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]";

function Block({ size }: { size: string }) {
  return <div className={`rounded-md bg-slate-200 dark:bg-hover ${size}`} />;
}

function Rows({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => (
    <div key={i} className="flex items-center gap-3 py-2">
      <Block size="size-8 rounded-full" />
      <div className="flex-1 space-y-2">
        <Block size={i % 2 ? "h-3 w-1/3" : "h-3 w-1/2"} />
        <Block size="h-2 w-1/4" />
      </div>
      <Block size="h-4 w-16" />
    </div>
  ));
}

export function UsageSkeleton({ tab }: { tab: Tab }) {
  return (
    <div role="status">
      <span className="sr-only">Cargando uso…</span>
      <div aria-hidden="true" className="space-y-4 motion-safe:animate-pulse">
        {tab === "limits" ? [0, 1].map(i => (
          <Card key={i}>
            <Block size="mb-4 h-6 w-32" />
            <Block size="mb-6 h-2 w-full" />
            <Block size="h-2 w-full" />
          </Card>
        )) : tab === "breakdown" ? (
          <Card><Rows count={8} /></Card>
        ) : (
          <>
            <div className={historyGrid}>
              <Card>
                <Block size="h-9 w-36" />
                <Block size="mt-1 mb-4 h-4 w-1/2" />
                <Rows count={2} />
              </Card>
              <Card>
                <Block size="mb-2 h-5 w-28" />
                <div className="flex aspect-[640/220] flex-col justify-between pb-[4%] pt-[1%]">
                  {[0, 1, 2, 3, 4].map(i => (
                    <div key={i} className="flex items-center gap-2">
                      <Block size="h-2 w-[6%]" />
                      <Block size="h-px flex-1" />
                    </div>
                  ))}
                </div>
              </Card>
            </div>
            <Card>
              <Block size="mb-3 h-5 w-20" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[0, 1, 2, 3, 4].map(i => (
                  <div key={i}>
                    <Block size="mb-2 h-3 w-3/4" />
                    <Block size="h-6 w-1/2" />
                  </div>
                ))}
              </div>
              {tab === "tokens" && <Block size="mt-2 h-4 w-1/3" />}
            </Card>
            <Card>
              <Block size="mb-3 h-5 w-28" />
              <Block size="mb-3 h-3 w-full rounded-full" />
              <div className="grid grid-cols-2 gap-y-1 sm:grid-cols-4">
                {[0, 1, 2, 3].map(i => <Block key={i} size="h-9 w-2/3" />)}
              </div>
            </Card>
            <Card><Rows count={4} /></Card>
          </>
        )}
      </div>
    </div>
  );
}
