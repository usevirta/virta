import type { ReactNode } from "react";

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
  choices?: readonly [string, string];
  choiceIds?: readonly [string, string];
  children: ReactNode;
};

export function Example({ name, description, choices, choiceIds, children }: ExampleProps) {
  return (
    <div className="art example">
      <div className="study" role="img" aria-label={description}>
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
