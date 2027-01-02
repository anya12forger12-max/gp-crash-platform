
// Games section
const GamesSection = () => {
  return (
    <div className="games-section">
      <h2>Play Games</h2>
      <div className="games-grid">
        <GameCard
          title="Crash"
          description="Bet before the plane flies away"
          onClick={() => alert('Crash game selected')}
        />
        <GameCard
          title="Dice"
          description="Roll the dice and win"
          onClick={() => alert('Dice game selected')}
        />
        <GameCard
          title="Coin Flip"
          description="Guess heads or tails"
          onClick={() => alert('Coin flip selected')}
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
