import type { CSSProperties, ReactNode } from "react";

// Keep the swatches and the example frames on the same Alto collection.
export const colors = [
  ["ink", "#152c38", "#f7f5ed"],
  ["paper", "#f7f5ed", "#122732"],
  ["surface", "#ffffff", "#203c47"],
  ["pine", "#245c4c", "#b8e4bf"],
  ["shade", "#10263526", "#00000050"],
] as const;

export const altoPalette: CSSProperties = Object.fromEntries(
  colors.flatMap(([name, light, dark]) => [
    ["--alto-" + name, light],
    ["--alto-dark-" + name, dark],
  ]),
);

export function TrailPhoto() {
  return (
    <img
      className="trail-photo"
      alt=""
      src="/dolomites.webp"
      width={1774}
      height={887}
      loading="lazy"
      decoding="async"
    />
  );
}

type ExampleProps = {
  name: string;
  description: string;
  interactive?: boolean;
  choices?: readonly [string, string];
  choiceIds?: readonly [string, string];
  children: ReactNode;
};

export function Example({
  name,
  description,
  interactive,
  choices,
  choiceIds,
  children,
}: ExampleProps) {
  return (
    <div className="art example">
      <div className="study" role={interactive ? "group" : "img"} aria-label={description}>
        {children}
      </div>
      {choices && (
        <div className="choices" role="radiogroup" aria-label={name + " example"}>
          {choices.map((choice, i) => (
            <label key={choice}>
              <input
                id={choiceIds?.[i]}
                aria-label={choice}
                type="radio"
                name={name}
                value={choice}
                defaultChecked={i === 0}
              />
              {choice}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
