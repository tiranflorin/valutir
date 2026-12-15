<?php

declare(strict_types=1);

namespace App\Tests\Support;

use Symfony\Bundle\FrameworkBundle\KernelBrowser;

/**
 * Server variables for a JSON request sent by the app itself, so App\Security\RequestOriginCheck lets it through.
 */
final class AppRequest
{
    /**
     * @return array<string, string>
     */
    public static function server(KernelBrowser $client): array
    {
        return [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_ORIGIN' => (string) $client->getContainer()->getParameter('frontend_url'),
        ];
    }
}
