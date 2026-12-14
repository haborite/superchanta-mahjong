import java.io.*;
import java.util.*;
import game.Game;
import other.GameLoader;
import other.context.Context;
import other.move.Move;
import other.trial.Trial;

/** Line protocol for the Ludii rules. Only the public game API is used.
 * Input: site (-1 lists moves), followed by name=value integer observations.
 * Output: mover, scores, continue flag, game-over flag, then legal sites. */
public final class Referee {
    public static void main(String[] args) throws Exception {
        Game game = GameLoader.loadGameFromFile(new File(args[0]));
        if (game == null) throw new IllegalStateException("Cannot compile " + args[0]);
        game.setMaxTurns(Integer.MAX_VALUE / 4);
        game.setMaxMoveLimit(Integer.MAX_VALUE / 4);
        Context c = new Context(game, new Trial(game));
        game.start(c);
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        for (String line; (line = in.readLine()) != null;) {
            String[] words = line.split(" ");
            int choice = Integer.parseInt(words[0]);
            for (int i=1; i<words.length; i++) {
                String[] pair = words[i].split("=");
                c.state().setValue(pair[0], Integer.parseInt(pair[1]));
            }
            c.trial().clearLegalMoves();
            StringJoiner legal = new StringJoiner(" ");
            Move selected = null;
            for (Move m : game.moves(c).moves()) {
                int site = m.fromNonDecision();
                legal.add(Integer.toString(site));
                if (site == choice) selected = m;
            }
            if (choice != -1) {
                if (selected == null) throw new IllegalArgumentException("Illegal site " + choice + " in " + legal);
                game.apply(c, selected);
            }
            StringJoiner out = new StringJoiner(" ", "LUD ", "");
            out.add(Integer.toString(c.state().mover()));
            for (int i=1;i<=4;i++) out.add(Integer.toString(c.score(i)));
            out.add(Integer.toString(c.state().getValue("SCResume")));
            out.add(c.trial().over() ? "1" : "0");
            if (choice == -1) out.add(legal.toString());
            System.out.println(out);
        }
    }
}
