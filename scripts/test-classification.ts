export interface ChapterClassificationRule {
  chapter_name: string;
  class_level: 'Class 11' | 'Class 12';
  keywords: string[];
}

export const PHYSICS_RULES: ChapterClassificationRule[] = [
  // Class 11
  {
    chapter_name: 'Vectors',
    class_level: 'Class 11',
    keywords: ['resultant of two vectors', 'angle between vectors', 'scalar product', 'vector product', 'cross product', 'standard resolved form', 'vectors p =', 'vectors a =', 'perpendicular to vector', 'vector']
  },
  {
    chapter_name: 'Error Analysis',
    class_level: 'Class 11',
    keywords: ['percentage error', 'least count', 'measuring scale', 'error in measurement', 'relative error', 'significant figures']
  },
  {
    chapter_name: 'Motion in a Plane',
    class_level: 'Class 11',
    keywords: ['projectile', 'height attained', 'time of flight', 'range of projectile', 'horizontal range', 'trajectory', 'initial velocity of an object', 'horizontal distance', 'projected upwards']
  },
  {
    chapter_name: 'Laws of Motion',
    class_level: 'Class 11',
    keywords: ['lift', 'apparent weight', 'pseudo force', 'friction', 'inclined plane', 'pulley', 'collision', 'head on and elastic', 'impulse', 'momentum', 'newton\'s law']
  },
  {
    chapter_name: 'Gravitation',
    class_level: 'Class 11',
    keywords: ['satellite', 'escape velocity', 'areal velocity', 'kepler', 'gravitational attraction', 'aphelion', 'perihelion', 'gravitational constant', 'orbit of planet', 'acceleration due to gravity']
  },
  {
    chapter_name: 'Thermal Properties of Matter',
    class_level: 'Class 11',
    keywords: ['thermal conduction', 'linear expansion', 'specific heat capacity', 'celsius', 'fahrenheit', 'calorimetry', 'latent heat', 'expansion of brass', 'rate of cooling']
  },
  {
    chapter_name: 'Sound',
    class_level: 'Class 11',
    keywords: ['speed of sound', 'doppler effect', 'sound wave', 'echo', 'claps', 'wavelength of sound', 'velocity of sound', 'tuning fork produces']
  },
  {
    chapter_name: 'Optics',
    class_level: 'Class 11',
    keywords: ['prism', 'angle of refraction', 'minimum deviation', 'convex lens', 'concave mirror', 'focal length', 'refraction', 'optical path', 'telescope', 'refractive index']
  },
  {
    chapter_name: 'Electrostatics (Class 11)',
    class_level: 'Class 11',
    keywords: ['point charges', 'equilateral triangle', 'coulomb', 'electric intensity', 'electric field at origin', 'electric field due to two point charges', 'net electric field']
  },
  {
    chapter_name: 'Semiconductors',
    class_level: 'Class 11',
    keywords: ['intrinsic semiconductor', 'extrinsic semiconductor', 'doping', 'p-type', 'n-type', 'majority carriers', 'minority carriers', 'band gap']
  },

  // Class 12
  {
    chapter_name: 'Rotational Dynamics',
    class_level: 'Class 12',
    keywords: ['moment of inertia', 'angular velocity', 'circular ring', 'rotating', 'radius of gyration', 'torque', 'rolling', 'banked', 'cyclist', 'centripetal', 'centrifugal', 'hollow cylinder', 'solid disc', 'vertical circle']
  },
  {
    chapter_name: 'Mechanical Properties of Fluids',
    class_level: 'Class 12',
    keywords: ['capillary', 'surface tension', 'viscosity', 'terminal velocity', 'streamline', 'bernoulli', 'spray pump', 'excess pressure', 'soap bubble', 'fluid', 'gauge pressure', 'atmospheric pressure', 'angle of contact', 'tube']
  },
  {
    chapter_name: 'Kinetic Theory of Gases and Radiation',
    class_level: 'Class 12',
    keywords: ['black body', 'wien', 'stefan', 'mean free path', 'rms value of current', 'pressure exerted by an ideal gas', 'emissive power', 'radiation curve', 'gas molecule', 'degree of freedom', 'molar specific heat']
  },
  {
    chapter_name: 'Thermodynamics',
    class_level: 'Class 12',
    keywords: ['adiabatic', 'isochoric', 'isothermal', 'isobaric', 'carnot', 'cyclic process', 'internal energy', 'work done by an ideal gas', 'heat engine', 'entropy']
  },
  {
    chapter_name: 'Oscillations',
    class_level: 'Class 12',
    keywords: ['s.h.m', 'shm', 'simple harmonic', 'pendulum', 'bob', 'spring', 'amplitude', 'phase difference', 'restoring force', 'periodic time', 'frequency in air and with frequency in water']
  },
  {
    chapter_name: 'Superposition of Waves',
    class_level: 'Class 12',
    keywords: ['organ pipe', 'hollow pipe', 'stretched wire', 'sonometer', 'beats', 'harmonics', 'overtone', 'resonance tube', 'transverse wave', 'stationary wave', 'piano wire']
  },
  {
    chapter_name: 'Wave Optics',
    class_level: 'Class 12',
    keywords: ['fraunhofer', 'fresnel', 'diffraction', 'interference', 'young', 'double slit', 'polarizer', 'polaroid', 'brewster', 'malus', 'resolving power', 'rayleigh']
  },
  {
    chapter_name: 'Electrostatics',
    class_level: 'Class 12',
    keywords: ['capacitor', 'capacitance', 'dielectric', 'dipole', 'potential', 'equipotential', 'gauss', 'electric flux', 'energy stored in a capacitor', 'parallel-plate']
  },
  {
    chapter_name: 'Current Electricity',
    class_level: 'Class 12',
    keywords: ['wheatstone', 'meter bridge', 'metre bridge', 'potentiometer', 'galvanometer', 'shunt', 'kirchhoff', 'potential gradient', 'ammeter', 'voltmeter', 'current i equal to']
  },
  {
    chapter_name: 'Magnetic Fields due to Electric Current',
    class_level: 'Class 12',
    keywords: ['solenoid', 'circular loop', 'biot-savart', 'ampere', 'lorentz', 'cyclotron', 'magnetic induction', 'magnetic field']
  },
  {
    chapter_name: 'Magnetic Materials',
    class_level: 'Class 12',
    keywords: ['susceptibility', 'permeability', 'diamagnetic', 'paramagnetic', 'ferromagnetic', 'hysteresis', 'curie', 'magnetic moment']
  },
  {
    chapter_name: 'Electromagnetic Induction',
    class_level: 'Class 12',
    keywords: ['faraday', 'lenz', 'eddy currents', 'self inductance', 'mutual inductance', 'induced emf', 'transformer', 'step-down', 'step-up', 'conducting rod', 'falling ring']
  },
  {
    chapter_name: 'AC Circuits',
    class_level: 'Class 12',
    keywords: ['lcr', 'alternating current', 'ac source', 'inductive reactance', 'capacitive reactance', 'impedance', 'power factor', 'resonance in ac', 'phasor diagram']
  },
  {
    chapter_name: 'Dual Nature of Radiation and Matter',
    class_level: 'Class 12',
    keywords: ['photoelectric', 'de-broglie', 'work function', 'threshold frequency', 'stopping potential', 'photon']
  },
  {
    chapter_name: 'Structure of Atoms and Nuclei',
    class_level: 'Class 12',
    keywords: ['bohr', 'hydrogen atom', 'rydberg', 'energy level', 'radioactive', 'half life', 'decay', 'alpha', 'beta', 'gamma', 'fission', 'fusion', 'binding energy', 'nucleus']
  },
  {
    chapter_name: 'Semiconductor Devices',
    class_level: 'Class 12',
    keywords: ['p-n junction', 'diode', 'zener', 'photodiode', 'solar cell', 'led', 'logic gate', 'nand', 'nor', 'transistor', 'rectifier', 'truth table']
  }
];

export const CHEMISTRY_RULES: ChapterClassificationRule[] = [
  // Class 11
  {
    chapter_name: 'Some Basic Concepts of Chemistry',
    class_level: 'Class 11',
    keywords: ['vapour density', 'molar mass', 'number of molecules', 'avogadro', 'percentage composition', 'empirical formula', 'stoichiometry', 'atoms present in']
  },
  {
    chapter_name: 'Structure of Atom',
    class_level: 'Class 11',
    keywords: ['quantum number', 'electronic configuration', 'bohr orbit', 'subshell', 'isotone', 'wavelength of 700 nm']
  },
  {
    chapter_name: 'Chemical Bonding',
    class_level: 'Class 11',
    keywords: ['lewis acid', 'bond angle', 'covalent character', 'expanded octet', 'hybridization', 'sigma bond', 'pi bond', 'vsepr', 'orbital overlap', 'bond order of n2+']
  },
  {
    chapter_name: 'Redox Reactions',
    class_level: 'Class 11',
    keywords: ['oxidation number', 'oxidant', 'reductant', 'oxidation process', 'reduction reaction', 'balancing redox']
  },
  {
    chapter_name: 'Elements of Group 1 and 2',
    class_level: 'Class 11',
    keywords: ['caco3', 'alkali metal', 'alkaline earth metal', 'slaked lime', 'limestone', 'marble', 'dihydrogen', 'basic oxide']
  },
  {
    chapter_name: 'States of Matter (Gaseous and Liquids)',
    class_level: 'Class 11',
    keywords: ['ideal gas', 'charles', 'boyle', 'dalton', 'diffusion', 'density of a gas', 'cycle tubes', 'expands in vacuum', 'bubble of air is underwater']
  },
  {
    chapter_name: 'Adsorption and Colloids (Surface Chemistry)',
    class_level: 'Class 11',
    keywords: ['absorption', 'adsorption', 'physisorption', 'chemisorption', 'colloid', 'emulsion', 'flocculating', 'sol', 'dispersed phase']
  },
  {
    chapter_name: 'Hydrocarbons',
    class_level: 'Class 11',
    keywords: ['dihedral angle', 'staggered', 'phenylethene', 'combustion reaction of alkane', 'ethane', 'propene and hbr', 'peroxide', 'markovnikov', 'anti-markovnikov', 'petrol refining']
  },
  {
    chapter_name: 'Basic Principles of Organic Chemistry',
    class_level: 'Class 11',
    keywords: ['carbocation', 'iupac name', 'optical activity', 'hyperconjugation', 'inductive effect', 'secondary carbon atoms', 'resonance effect', 'cyclobutanol', 'bromoheptan']
  },
  {
    chapter_name: 'Chemistry in Everyday Life',
    class_level: 'Class 11',
    keywords: ['fats', 'paste is used in dry cell', 'nanoparticle', 'soap', 'saponification', 'aspirin', 'paracetamol', 'disinfectant']
  },

  // Class 12
  {
    chapter_name: 'Solid State',
    class_level: 'Class 12',
    keywords: ['crystal', 'unit cell', 'fcc', 'bcc', 'packing efficiency', 'density of metal', 'schottky', 'frenkel', 'voids', 'tetrahedral void', 'octahedral void', 'f-centre']
  },
  {
    chapter_name: 'Solutions',
    class_level: 'Class 12',
    keywords: ['osmotic pressure', 'vapour pressure', 'raoult', 'colligative', 'freezing point', 'boiling point', 'molar conductivity', 'molal elevation', 'isotonic', 'hypertonic', 'hypotonic']
  },
  {
    chapter_name: 'Ionic Equilibria',
    class_level: 'Class 12',
    keywords: ['degree of dissociation', 'ph of', 'buffer', 'solubility product', 'common ion', 'hydrolysis of salt', 'strong electrolyte']
  },
  {
    chapter_name: 'Chemical Thermodynamics',
    class_level: 'Class 12',
    keywords: ['enthalpy', 'internal energy', 'gibbs free energy', 'spontaneous', 'hess', 'heat of combustion', 'isothermal and reversibly', 'pv type of work', 'deltah = deltau']
  },
  {
    chapter_name: 'Electrochemistry',
    class_level: 'Class 12',
    keywords: ['emf of', 'cell potential', 'kohlrausch', 'faraday', 'nernst', 'fuel cell', 'dry cell', 'lead accumulator', 'conductivity cell', 'standard reduction potential']
  },
  {
    chapter_name: 'Chemical Kinetics',
    class_level: 'Class 12',
    keywords: ['rate law', 'order of reaction', 'half life', 'molecularity', 'rate constant', 'activation energy', 'arrhenius', 'first order', 'zero order', 'second order']
  },
  {
    chapter_name: 'Elements of Groups 16, 17 and 18',
    class_level: 'Class 12',
    keywords: ['group 16', 'group 17', 'group 18', 'ozone', 'sulfuric acid', 'halogens', 'helium in mri', 'freon', 'hydride with lowest acid', 'hclo']
  },
  {
    chapter_name: 'Transition and Inner Transition Elements',
    class_level: 'Class 12',
    keywords: ['lanthanoid', 'actinoid', 'd-block', 'f-block', 'magnetic moment in cr', 'melting point of transition', 'plutonium', 'transition metal', 'alloy']
  },
  {
    chapter_name: 'Coordination Compounds',
    class_level: 'Class 12',
    keywords: ['coordination complex', 'ligand', 'chelate', 'bidentate', 'iupac name of complex', 'edta', 'cisplatin', 'anionic sphere']
  },
  {
    chapter_name: 'Halogen Derivatives',
    class_level: 'Class 12',
    keywords: ['alkyl halide', 'aryl halide', 'sn1', 'sn2', 'ddt', 'chlorobenzene', 'wurtz', 'fittig', 'sandmeyer', 'allylic', 'benzylic']
  },
  {
    chapter_name: 'Alcohols, Phenols and Ethers',
    class_level: 'Class 12',
    keywords: ['carbinol', 'kolbe', 'reimer-tiemann', 'williamson', 'phenol', 'cresol', 'lucas reagent', 'anisole', 'salicylaldehyde']
  },
  {
    chapter_name: 'Aldehydes, Ketones and Carboxylic Acids',
    class_level: 'Class 12',
    keywords: ['stephen reaction', 'clemmensen', 'wolff-kishner', 'aldol', 'cannizzaro', 'fehling', 'tollens', 'carboxylic acid', 'benzoic acid', 'formaldehyde', 'dibal-h']
  },
  {
    chapter_name: 'Amines',
    class_level: 'Class 12',
    keywords: ['mendius', 'hofmann', 'hinsberg', 'diazonium', 'ethyl amine', 'primary amine', 'secondary amine', 'tertiary amine', 'acetonitrile']
  },
  {
    chapter_name: 'Biomolecules',
    class_level: 'Class 12',
    keywords: ['glucose', 'fructose', 'keratin', 'saccharic acid', 'glucopyranose', 'amino acid', 'nitrogen base', 'uracil', 'thymine', 'dna', 'rna', 'disaccharide', 'zwitter ion']
  },
  {
    chapter_name: 'Introduction to Polymer Chemistry',
    class_level: 'Class 12',
    keywords: ['polymer', 'nylon', 'bakelite', 'teflon', 'phbv', 'monomer', 'caprolactum', 'addition polymer', 'condensation polymer', 'copolymer', 'terywool']
  },
  {
    chapter_name: 'Green Chemistry and Nanochemistry',
    class_level: 'Class 12',
    keywords: ['green chemistry', 'nanochemistry', 'atom economy', 'sol gel', 'nanoparticle', 'fullerene', 'carbon black']
  }
];

export const BIOLOGY_RULES: ChapterClassificationRule[] = [
  // Class 11
  {
    chapter_name: 'Biomolecules',
    class_level: 'Class 11',
    keywords: ['enzyme', 'substrate', 'km value', 'isomerase', 'fatty acid', 'lecithin', 'polysaccharide', 'lipid', 'dentin', 'protein structure', 'unsaturated fatty acid', 'amino acid', 'terpene cannabinol', 'transamination']
  },
  {
    chapter_name: 'Respiration and Energy Transfer',
    class_level: 'Class 11',
    keywords: ['glycolysis', 'krebs', 'tca cycle', 'substrate level phosphorylation', 'ets', 'oxidative phosphorylation', 'respiratory quotient', 'fermentation', 'pgal', 'nadh', 'fadh', 'aerobic respiration', 'emp pathway']
  },
  {
    chapter_name: 'Human Nutrition',
    class_level: 'Class 11',
    keywords: ['kwashiorkor', 'marasmus', 'enterokinase', 'digestive', 'liver', 'bile', 'cardiac sphincter', 'oesophagus', 'pepsin', 'trypsin', 'crypts of lieberkuhn', 'salivary', 'teeth', 'molar', 't.s. of gut', 'gastric juice']
  },
  {
    chapter_name: 'Excretion and Osmoregulation',
    class_level: 'Class 11',
    keywords: ['nephron', 'loop of henle', 'tubular secretion', 'atrial natriuretic', 'renal failure', 'creatinine', 'urea', 'ornithine', 'glomerular', 'vasa recta', 'ammonotelic', 'ureotelic', 'uricotelic', 'kidney', 'urine', 'juxtaglomerular']
  },

  // Class 12
  {
    chapter_name: 'Reproduction in Lower and Higher Plants',
    class_level: 'Class 12',
    keywords: ['microspore', 'pollen', 'anther', 'dichogamy', 'polyembryony', 'sporopollenin', 'endosperm', 'double fertilization', 'syngamy', 'triple fusion', 'ornithophily', 'anemophilous', 'hydrophilous', 'cleistogamy', 'monocot seed', 'embryosac', 'whorls']
  },
  {
    chapter_name: 'Reproduction in Lower and Higher Animals',
    class_level: 'Class 12',
    keywords: ['spermatogenesis', 'oogenesis', 'cleavage', 'blastocyst', 'mesodermal', 'graafian follicle', 'estrogen', 'progesterone', 'menstrual', 'parturition', 'contraceptive', 'lippes loop', 'cu-t', 'relaxin', 'trimester', 'seminiferous', 'ovary']
  },
  {
    chapter_name: 'Inheritance and Variation',
    class_level: 'Class 12',
    keywords: ['monohybrid', 'dihybrid', 'mendel', 'turner\'s syndrome', 'down\'s syndrome', 'colour-blindness', 'color blindness', 'linkage', 'sex linkage', 'pleiotropy', 'codominance', 'incomplete dominance', 'hardy-weinberg', 'thalassemia', 'klinefelter', 'genotype']
  },
  {
    chapter_name: 'Molecular Basis of Inheritance',
    class_level: 'Class 12',
    keywords: ['dna fingerprinting', 'vntr', 'dna replication', 'transcription', 'translation', 'helicase', 'dna polymerase', 'hershey-chase', 'lac operon', 'genetic code', 'human genome project', 'phosphodiester', 'okazaki', 'trna', 'replicon', 'splicing']
  },
  {
    chapter_name: 'Origin and Evolution of Life',
    class_level: 'Class 12',
    keywords: ['homologous', 'analogous', 'cranial capacity', 'neanderthal', 'weismann', 'darwin', 'primitive atmosphere', 'speciation', 'industrial melanism', 'evolution', 'mesozoic', 'coelacanth']
  },
  {
    chapter_name: 'Plant Water Relation',
    class_level: 'Class 12',
    keywords: ['apoplast', 'symplast', 'facilitated diffusion', 'transpiration', 'cuticular transpiration', 'root pressure', 'capillarity', 'water absorption', 'stomata', 'epistomatic', 'hypostomatic', 'amphistomatic', 'velamen', 'lenticels', 'xylem']
  },
  {
    chapter_name: 'Plant Growth and Mineral Nutrition',
    class_level: 'Class 12',
    keywords: ['brown heart disease', 'nitrogen cycle', 'auxin', 'cytokinin', 'gibberellin', 'photoperiodism', 'vernalization', 'relative growth rate', 'deficiency of boron', 'chlorosis', 'necrosis', 'molybdenum', 'crescograph', 'auxanometer']
  },
  {
    chapter_name: 'Respiration and Circulation',
    class_level: 'Class 12',
    keywords: ['inspiration', 'respiratory volume', 'tidal volume', 'residual volume', 'lungs', 'alveoli', 'heart rate', 'cardiac output', 'stroke volume', 'thrombocytes', 'erythrocytes', 'rbc', 'ecg', 'blood pressure', 'valves of heart', 'lymph', 'haemoglobin', 'larynx', 'pharynx']
  },
  {
    chapter_name: 'Control and Co-ordination',
    class_level: 'Class 12',
    keywords: ['central nervous system', 'cns', 'synapse', 'action potential', 'parasympathetic', 'sympathetic', 'corpora quadrigemina', 'hypothalamus', 'thyroxine', 'red nucleus', 'cranial nerve', 'eye', 'ear', 'fovea', 'reflex', 'hormone', 'cortisol', 'cerebrum', 'brain']
  },
  {
    chapter_name: 'Human Health and Diseases',
    class_level: 'Class 12',
    keywords: ['cannabinoids', 'viral diseases', 'wuchereria bancrofti', 'malaria', 'typhoid', 'immunity', 'acquired immunity', 'antibody', 'antigen', 'interferon', 'psychological disorder', 'hiv', 'heroin', 'pathogen', 'cancer', 'vaccine', 'pus', 'smoking']
  },
  {
    chapter_name: 'Enhancement of Food Production',
    class_level: 'Class 12',
    keywords: ['poultry', 'layer variety', 'fortified crops', 'moet', 'bioherbicide', 'plant breeding', 'animal breeding', 'inbreeding', 'outbreeding', 'cross breeding', 'sugar cane', 'tissue culture', 'yoghurt', 'antibiotic']
  },
  {
    chapter_name: 'Biotechnology',
    class_level: 'Class 12',
    keywords: ['rdna', 'bt corn', 'recombinant', 'plasmid', 'ti plasmid', 'gel electrophoresis', 'pcr', 'restriction endonuclease', 'dna ligase', 'transgenic', 'biopiracy', 'bioethics', 'vector', 'cloning']
  },
  {
    chapter_name: 'Organisms and Populations',
    class_level: 'Class 12',
    keywords: ['niche', 'population growth', 'natality', 'mortality', 'immigration', 'adaptation', 'commensalism', 'parasitism', 'mutualism', 'competition', 'gause', 'exponential growth curve', 'carrying capacity', 'hibernation', 'brood parasitism']
  },
  {
    chapter_name: 'Ecosystems and Energy Flow',
    class_level: 'Class 12',
    keywords: ['food chain', '1000 joules of energy', 'primary productivity', 'net primary productivity', 'ecological service', 'secondary succession', 'pyramid of biomass', 'pyramid of energy', 'phosphorus cycle', 'decomposition', 'trophic level', 'sere']
  },
  {
    chapter_name: 'Biodiversity, Conservation and Environmental Issues',
    class_level: 'Class 12',
    keywords: ['biodiversity act', 'montreal protocol', 'particulate matter', 'electrostatic precipitator', 'loss of biodiversity', 'habitat loss', 'alien species', 'rivet popper', 'green house effect', 'ozone layer', 'mangoes due to intraspecific diversity', 'sound levels above']
  }
];
