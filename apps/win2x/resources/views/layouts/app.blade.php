{{-- Standalone layout for Laravel UI auth pages.

     The game layout (resources/views/layout.blade.php) is rendered through the
     app's base Controller, which shares $settings, $stats, $messages, etc.
     Laravel's built-in auth controllers do not extend it, so those variables
     are undefined there. Keep auth pages self-contained instead of coupling
     them to game state. --}}
<!DOCTYPE html>
<html lang="{{ str_replace('_', '-', app()->getLocale()) }}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="csrf-token" content="{{ csrf_token() }}">
    <title>{{ __('Auth') }} — {{ config('app.name', 'WIN2X') }}</title>
    <link rel="stylesheet" href="https://stackpath.bootstrapcdn.com/bootstrap/4.1.1/css/bootstrap.min.css">
    <script src="https://code.jquery.com/jquery-3.3.1.min.js"></script>
    <script>$.ajaxSetup({ headers: { "X-CSRF-TOKEN": $('meta[name="csrf-token"]').attr("content") } });</script>
</head>
<body>
    <main class="py-4">
        @yield('content')
    </main>
</body>
</html>
