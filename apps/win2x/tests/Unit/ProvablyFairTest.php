<?php namespace Tests\Unit;

use App\Support\ProvablyFair;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

final class ProvablyFairTest extends TestCase
{
    public function testSeedCommitmentHidesTheSeedAndIsStable(): void
    {
        $seed = ProvablyFair::newServerSeed();

        $this->assertSame(64, strlen($seed));
        $this->assertSame(hash('sha256', $seed), ProvablyFair::seedCommitment($seed));
        $this->assertNotSame($seed, ProvablyFair::seedCommitment($seed));
    }

    public function testCommitAndVerifyAreDeterministicAndIncludeBetData(): void
    {
        $seed = 'server-secret';
        $round = 'dice:abc';
        $bet = '{"sum":"10","perc":"50"}';
        $commit = ProvablyFair::commit($seed, $round, $bet, 'client-seed');

        $this->assertSame(64, strlen($commit));
        $this->assertTrue(ProvablyFair::verify($commit, $seed, $round, $bet, 'client-seed'));
        $this->assertFalse(ProvablyFair::verify($commit, $seed, $round, $bet, 'other-client'));
        $this->assertFalse(ProvablyFair::verify($commit, $seed, $round, '{"sum":"11"}', 'client-seed'));
        $this->assertFalse(ProvablyFair::verify($commit, 'wrong-seed', $round, $bet, 'client-seed'));
        $this->assertFalse(ProvablyFair::verify($commit, $seed, 'dice:other', $bet, 'client-seed'));
    }

    public function testRollIsDerivedFromTheCommitmentAndStaysInRange(): void
    {
        $seed = 'server-secret';
        $round = 'dice:abc';
        $bet = '{"sum":"10","perc":"50"}';

        $first = ProvablyFair::roll($seed, $round, $bet, 'client-seed', 0, 10000);
        $second = ProvablyFair::roll($seed, $round, $bet, 'client-seed', 0, 10000);

        $this->assertSame($first, $second);
        $this->assertGreaterThanOrEqual(0, $first);
        $this->assertLessThanOrEqual(10000, $first);
        $this->assertNotSame($first, ProvablyFair::roll($seed, $round, $bet, 'different', 0, 10000));
        $this->assertGreaterThanOrEqual(5, ProvablyFair::roll($seed, $round, $bet, '', 5, 10));
        $this->assertLessThanOrEqual(10, ProvablyFair::roll($seed, $round, $bet, '', 5, 10));
    }

    public function testClientSeedsAreBounded(): void
    {
        $this->assertSame('abc-123_XYZ', ProvablyFair::normalizeClientSeed(' abc-123_XYZ '));
        $this->assertSame('', ProvablyFair::normalizeClientSeed(null));

        foreach (['<script>', 'a b', str_repeat('a', 65)] as $invalid) {
            try {
                ProvablyFair::normalizeClientSeed($invalid);
                $this->fail('Invalid client seed was accepted');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testRoundIdsAreNamespacedAndUnique(): void
    {
        $first = ProvablyFair::newRoundId('dice');
        $second = ProvablyFair::newRoundId('dice');

        $this->assertStringStartsWith('dice:', $first);
        $this->assertNotSame($first, $second);
    }
}
