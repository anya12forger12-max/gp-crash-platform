// Games section
const GamesSection = () => {
  return (
    <div className="games-section">
      <h2>Play Games</h2>
      <div className="games-grid">
        <GameCard
          title="Aviator"
          description="Bet before the plane flies away, cash out before crash"
          onClick={() => alert('Aviator game selected')}
        />
        <GameCard
          title="Balloon"
          description="Watch the balloon grow, cash out before it pops"
          onClick={() => alert('Balloon game selected')}
        />
        <GameCard
          title="Pilot Chicken"
          description="Three risk levels, cash out before leaving"
          onClick={() => alert('Pilot Chicken game selected')}
        />
        <GameCard
          title="Trader"
          description="Number moves, cash out at your chosen point"
          onClick={() => alert('Trader game selected')}
        />
        <GameCard
          title="Mines"
          description="Reveal stars, avoid bombs in 5x5 grid"
          onClick={() => alert('Mines game selected')}
        />
        <GameCard
          title="Goal"
          description="Football field, pick safe squares to advance"
          onClick={() => alert('Goal game selected')}
        />
        <GameCard
          title="HiLo"
          description="Guess if next card is higher, lower, or same"
          onClick={() => alert('HiLo game selected')}
        />
        <GameCard
          title="Dice"
          description="Pick a number, guess if roll will be above or below"
          onClick={() => alert('Dice game selected')}
        />
        <GameCard
          title="Plinko"
          description="Disc drops through pegs, land in multiplier slot"
          onClick={() => alert('Plinko game selected')}
        />
        <GameCard
          title="Keno"
          description="Pick numbers, draw 20 from 80, more matches = bigger prize"
          onClick={() => alert('Keno game selected')}
        />
        <GameCard
          title="Mini Roulette"
          description="12-number wheel, bet on where the ball stops"
          onClick={() => alert('Mini Roulette game selected')}
        />
        <GameCard
          title="HiLo"
          description="Quick one-screen betting game"
          onClick={() => alert('HotLine game selected')}
        />
      </div>
    </div>
  );
};

type GameCardProps = {
  title: string;
  description: string;
  onClick: () => void;
};

type GamesSectionProps = {};

function GameCard({ title, description, onClick }: GameCardProps) {
  return (
    <div className="game-card" onClick={onClick}>
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
}
