FROM composer:2 AS vendor

WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install \
      --no-interaction \
      --no-scripts \
      --no-dev \
      --prefer-dist \
      --optimize-autoloader

FROM php:8.3-apache

RUN apt-get update && apt-get install -y --no-install-recommends \
      git \
      unzip \
      wget \
      default-mysql-client \
      libfreetype6-dev \
      libicu-dev \
      libjpeg62-turbo-dev \
      libonig-dev \
      libpng-dev \
      libxml2-dev \
      libzip-dev \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install -j"$(nproc)" \
      bcmath gd intl mbstring pdo_mysql xml zip \
    && a2enmod rewrite \
    && rm -rf /var/lib/apt/lists/*

# adminer.php ships in public/. Deny it by default; opt in with
# WIN2X_ADMINER_ENABLED=true on a port restricted to a trusted network.
COPY docker/apache-adminer.conf /etc/apache2/conf-available/win2x-adminer.conf
RUN a2enconf win2x-adminer

# Serve Laravel's public/ directory as the Apache document root.
ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!${APACHE_DOCUMENT_ROOT}!g' \
      /etc/apache2/sites-available/*.conf \
    && sed -ri -e 's!/var/www/!${APACHE_DOCUMENT_ROOT}!g' \
      /etc/apache2/apache2.conf /etc/apache2/conf-available/*.conf

WORKDIR /var/www/html
COPY --from=vendor /app/vendor ./vendor
COPY . .

RUN mkdir -p storage/framework/{cache,sessions,testing,views} storage/logs bootstrap/cache \
    && chown -R www-data:www-data storage bootstrap/cache \
    && php artisan package:discover --ansi || true

COPY docker-entrypoint.sh /usr/local/bin/win2x-entrypoint
RUN chmod +x /usr/local/bin/win2x-entrypoint

EXPOSE 80
ENTRYPOINT ["win2x-entrypoint"]
