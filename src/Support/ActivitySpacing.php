<?php

namespace EggSwitch\Support;

/**
 * The panel sorts the activity log by timestamp to the second, with no
 * tiebreaker, so events of one request written within the same second can
 * show up out of order. The extension spaces its own events one second apart:
 * a few seconds per request, for a log that reads in the right order.
 */
class ActivitySpacing
{
    public static function wait(): void
    {
        sleep(1);
    }
}
